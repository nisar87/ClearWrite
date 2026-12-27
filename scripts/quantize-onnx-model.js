// Build-time only: turns a float ONNX transformer into the small int8 form ClearWrite ships.
// Matrix multiplications with a constant weight become dynamically quantized (MatMulInteger, which
// ONNX Runtime fuses into its fast int8 kernel) and embedding tables are stored as int8. Weights
// stored as float16 are read directly. The output is byte-for-byte repeatable, so
// fetch-grammar-model.js can pin its SHA-256 as well as the source file's.
// No Python and no extra packages: ONNX files are plain protobuf, and only a few fields matter here.

const FLOAT = 1;
const INT8 = 3;
const FLOAT16 = 10;
const MIN_WEIGHT_ELEMENTS = 1024;
// 7-bit weights, one scale per output column. Full 8-bit weights overflow the 16-bit sums older
// processors (AVX2 without VNNI) use for int8 products and silently change results.
const LIMIT = 63;

function readVarint(buffer, state) {
  let result = 0;
  let scale = 1;
  let byte;
  do {
    byte = buffer[state.at];
    state.at += 1;
    result += (byte & 0x7f) * scale;
    scale *= 128;
  } while (byte & 0x80);
  return result;
}

function* fields(buffer) {
  const state = { at: 0 };
  while (state.at < buffer.length) {
    const from = state.at;
    const key = readVarint(buffer, state);
    const wire = key & 7;
    const field = key >>> 3;
    let value;
    if (wire === 0) value = readVarint(buffer, state);
    else if (wire === 1) { value = buffer.subarray(state.at, state.at + 8); state.at += 8; }
    else if (wire === 2) { const length = readVarint(buffer, state); value = buffer.subarray(state.at, state.at + length); state.at += length; }
    else if (wire === 5) { value = buffer.subarray(state.at, state.at + 4); state.at += 4; }
    else throw new Error(`Unsupported protobuf wire type ${wire}`);
    yield { field, wire, value, raw: buffer.subarray(from, state.at) };
  }
}

function varint(value) {
  const bytes = [];
  let rest = value;
  while (rest >= 128) { bytes.push((rest % 128) | 0x80); rest = Math.floor(rest / 128); }
  bytes.push(rest);
  return Buffer.from(bytes);
}
const bytesField = (field, value) => {
  const body = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return Buffer.concat([varint(field * 8 + 2), varint(body.length), body]);
};
const intField = (field, value) => Buffer.concat([varint(field * 8), varint(value)]);

function parseNode(buffer) {
  const node = { inputs: [], outputs: [], op: '', raw: buffer };
  for (const { field, value } of fields(buffer)) {
    if (field === 1) node.inputs.push(value.toString('utf8'));
    else if (field === 2) node.outputs.push(value.toString('utf8'));
    else if (field === 4) node.op = value.toString('utf8');
  }
  return node;
}
function makeNode(op, inputs, outputs, attributes = []) {
  return Buffer.concat([
    ...inputs.map((name) => bytesField(1, name)), ...outputs.map((name) => bytesField(2, name)),
    bytesField(3, `${outputs[0]}_node`), bytesField(4, op), ...attributes.map((attribute) => bytesField(5, attribute)),
  ]);
}
const intAttribute = (name, value) => Buffer.concat([bytesField(1, name), intField(3, value), intField(20, 2)]);

function parseTensor(buffer) {
  const tensor = { dims: [], type: 0, name: '', data: null, raw: buffer };
  const floats = [];
  for (const { field, wire, value } of fields(buffer)) {
    if (field === 1 && wire === 0) tensor.dims.push(value);
    else if (field === 1) { const state = { at: 0 }; while (state.at < value.length) tensor.dims.push(readVarint(value, state)); }
    else if (field === 2) tensor.type = value;
    else if (field === 4) floats.push(value);
    else if (field === 8) tensor.name = value.toString('utf8');
    else if (field === 9) tensor.data = value;
  }
  if (!tensor.data && floats.length) tensor.data = Buffer.concat(floats);
  return tensor;
}
function makeTensor(name, dims, type, data) {
  return Buffer.concat([...dims.map((dim) => intField(1, dim)), intField(2, type), bytesField(8, name), bytesField(9, data)]);
}

let halfTable;
function halfToFloat(half) {
  const sign = half & 0x8000 ? -1 : 1;
  const exponent = (half >> 10) & 0x1f;
  const fraction = half & 0x3ff;
  if (!exponent) return sign * fraction * 2 ** -24;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}
function toFloats(tensor) {
  // Copy: the bytes inside the file are not aligned for typed arrays.
  const copy = Uint8Array.prototype.slice.call(tensor.data);
  if (tensor.type === FLOAT) return new Float32Array(copy.buffer, 0, copy.length / 4);
  halfTable ??= Float32Array.from({ length: 65536 }, (_, half) => halfToFloat(half));
  const halves = new Uint16Array(copy.buffer, 0, copy.length / 2);
  const result = new Float32Array(halves.length);
  for (let index = 0; index < halves.length; index += 1) result[index] = halfTable[halves[index]];
  return result;
}
const floatBytes = (values) => Buffer.from(values.buffer, values.byteOffset, values.byteLength);

function quantizeWeights(values, columns) {
  const limits = new Float64Array(columns);
  for (let index = 0; index < values.length; index += 1) {
    const size = Math.abs(values[index]);
    if (size > limits[index % columns]) limits[index % columns] = size;
  }
  const scales = Float32Array.from(limits, (limit) => limit / LIMIT || 1);
  const data = new Int8Array(values.length);
  for (let index = 0; index < values.length; index += 1) data[index] = Math.max(-LIMIT, Math.min(LIMIT, Math.round(values[index] / scales[index % columns])));
  return { scales, data: Buffer.from(data.buffer) };
}

export function quantizeOnnxModel(source) {
  const model = [...fields(source)];
  const graphField = model.find((entry) => entry.field === 7);
  if (!graphField) throw new Error('Not an ONNX model.');
  const nodes = [];
  const tensors = new Map();
  const others = [];
  for (const entry of fields(graphField.value)) {
    if (entry.field === 1) nodes.push(parseNode(entry.value));
    else if (entry.field === 5) { const tensor = parseTensor(entry.value); tensors.set(tensor.name, tensor); }
    else others.push(entry.raw);
  }
  // A float16 weight is followed by a Cast to float32: read the weight as floats and drop the Cast.
  const alias = new Map();
  let active = nodes.filter((node) => {
    if (node.op !== 'Cast' || tensors.get(node.inputs[0])?.type !== FLOAT16) return true;
    alias.set(node.outputs[0], node.inputs[0]);
    return false;
  });
  const weightOf = (name) => {
    const tensor = tensors.get(alias.get(name) ?? name);
    return tensor && (tensor.type === FLOAT || (tensor.type === FLOAT16 && alias.has(name))) ? tensor : undefined;
  };
  const uses = new Map();
  for (const node of active) for (const input of node.inputs) uses.set(input, (uses.get(input) || 0) + 1);

  const added = [];
  const quantized = new Map();
  const dynamicInputs = new Map();
  const quantizedName = (name, tensor, columns) => {
    if (!quantized.has(name)) {
      const { scales, data } = quantizeWeights(toFloats(tensor), columns);
      const shape = columns > 1 ? [columns] : [];
      added.push(makeTensor(`${name}_q`, tensor.dims, INT8, data), makeTensor(`${name}_scale`, shape, FLOAT, floatBytes(scales)), makeTensor(`${name}_zero`, shape, INT8, Buffer.alloc(columns)));
      quantized.set(name, 0);
    }
    quantized.set(name, quantized.get(name) + 1);
    return name;
  };
  active = active.flatMap((node) => {
    const out = node.outputs[0];
    const weight = weightOf(node.inputs[node.op === 'Gather' ? 0 : 1]);
    const large = weight?.dims.length === 2 && weight.dims[0] * weight.dims[1] >= MIN_WEIGHT_ELEMENTS;
    if (node.op === 'MatMul' && large) {
      const name = quantizedName(node.inputs[1], weight, weight.dims[1]);
      const input = node.inputs[0];
      const result = [];
      if (!dynamicInputs.has(input)) {
        dynamicInputs.set(input, `${input}_dyn`);
        result.push(makeNode('DynamicQuantizeLinear', [input], [`${input}_dyn`, `${input}_dyn_scale`, `${input}_dyn_zero`]));
      }
      result.push(
        makeNode('MatMulInteger', [`${input}_dyn`, `${name}_q`, `${input}_dyn_zero`, `${name}_zero`], [`${out}_int`]),
        makeNode('Cast', [`${out}_int`], [`${out}_float`], [intAttribute('to', FLOAT)]),
        makeNode('Mul', [`${input}_dyn_scale`, `${name}_scale`], [`${out}_scale`]),
        makeNode('Mul', [`${out}_float`, `${out}_scale`], [out]),
      );
      return result;
    }
    if (node.op === 'Gather' && large) {
      const name = quantizedName(node.inputs[0], weight, 1);
      return [
        makeNode('Gather', [`${name}_q`, node.inputs[1]], [`${out}_int`]),
        makeNode('DequantizeLinear', [`${out}_int`, `${name}_scale`, `${name}_zero`], [out]),
      ];
    }
    return [node.raw];
  });

  const kept = [];
  const names = new Map([...alias].map(([output, input]) => [input, output]));
  for (const tensor of tensors.values()) {
    const name = names.get(tensor.name) ?? tensor.name;
    if (quantized.has(name) && quantized.get(name) === uses.get(name)) continue;
    kept.push(tensor.type === FLOAT16 && names.has(tensor.name) ? makeTensor(name, tensor.dims, FLOAT, floatBytes(toFloats(tensor))) : tensor.raw);
  }
  const graph = Buffer.concat([
    ...active.map((node) => bytesField(1, node)),
    ...kept.map((tensor) => bytesField(5, tensor)), ...added.map((tensor) => bytesField(5, tensor)), ...others,
  ]);
  return Buffer.concat(model.map((entry) => (entry.field === 7 ? bytesField(7, graph) : entry.raw)));
}
