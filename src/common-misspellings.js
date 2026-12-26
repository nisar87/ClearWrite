// Well-known misspellings with one sensible correction, whatever the word statistics say.
// Only strings that are not English words themselves, and corrections that are spelled the same
// in every dialect. "word:correction", lower case.
const PAIRS = `
abscence:absence absense:absence abundent:abundant acceptible:acceptable accidently:accidentally accomodate:accommodate accomodation:accommodation accross:across acheive:achieve acheived:achieved acheivement:achievement acknowlege:acknowledge acommodate:accommodate acquaintence:acquaintance adress:address adresses:addresses agressive:aggressive agression:aggression allready:already amature:amateur ammount:amount anounce:announce annoucement:announcement anual:annual apparant:apparent apparantly:apparently appearence:appearance apreciate:appreciate appologise:apologise appologize:apologize aproach:approach aproximately:approximately arguement:argument assesment:assessment assistence:assistance attatch:attach attatched:attached attachement:attachment attendence:attendance availble:available availible:available awfull:awful
basicly:basically beacuse:because becasue:because becuase:because becomming:becoming begining:beginning beleive:believe beleived:believed benifit:benefit benefical:beneficial beutiful:beautiful beautifull:beautiful beggining:beginning buisness:business bussiness:business
calender:calendar calenders:calendars carefull:careful catagory:category cheif:chief collegue:colleague collegues:colleagues colleage:colleague comming:coming commited:committed comittee:committee commitee:committee committment:commitment comparision:comparison compatable:compatible completly:completely concensus:consensus confortable:comfortable congradulations:congratulations concious:conscious consistant:consistent continous:continuous convinient:convenient corespondence:correspondence critisism:criticism curiousity:curiosity curriculem:curriculum
decison:decision definatly:definitely definately:definitely definitly:definitely definetly:definitely dependance:dependence desicion:decision desing:design desinged:designed desinger:designer desings:designs developement:development developped:developed diffrent:different diffrence:difference dilema:dilemma dissapear:disappear dissapoint:disappoint dissapointed:disappointed discusion:discussion
eachother:each_other efficency:efficiency eligable:eligible embarass:embarrass embarassed:embarrassed embarassing:embarrassing enviroment:environment equiptment:equipment especialy:especially exagerate:exaggerate excede:exceed excelent:excellent excercise:exercise existance:existence expence:expense experiance:experience explaination:explanation extention:extension extremly:extremely
familar:familiar febuary:february finaly:finally foriegn:foreign forseeable:foreseeable fourty:forty freind:friend freinds:friends frequentley:frequently
garantee:guarantee gaurantee:guarantee guarentee:guarantee gaurd:guard generaly:generally goverment:government gramatically:grammatically grammer:grammar gratefull:grateful greatful:grateful
happend:happened happenned:happened harrass:harass harrassment:harassment heigth:height hieght:height helpfull:helpful heirarchy:hierarchy hygeine:hygiene
imediately:immediately immediatly:immediately immediatley:immediately importent:important incase:in_case independant:independent independantly:independently infact:in_fact inconvinience:inconvenience incovenience:inconvenience intial:initial intrested:interested intresting:interesting interupt:interrupt irrelevent:irrelevant
jist:gist keybord:keyboard keybords:keyboards knowlege:knowledge knowledgable:knowledgeable
lenght:length liase:liaise liason:liaison libary:library
maintainance:maintenance maintainence:maintenance maintenence:maintenance managment:management millenium:millennium miniscule:minuscule mispell:misspell mispelled:misspelled mispelling:misspelling
necesary:necessary neccessary:necessary neccesary:necessary necessarry:necessary negociate:negotiate nessecary:necessary noticable:noticeable
occassion:occasion occasionaly:occasionally occassionally:occasionally occured:occurred occuring:occurring occurence:occurrence occurrance:occurrence oppurtunity:opportunity oportunity:opportunity opperation:operation orginal:original
paralel:parallel particulary:particularly payed:paid peice:piece percieve:perceive performence:performance permanant:permanent persistant:persistent persue:pursue persuing:pursuing posession:possession posible:possible potatos:potatoes preceeding:preceding prefered:preferred preferrable:preferable presance:presence privelege:privilege priviledge:privilege probaly:probably probly:probably proccess:process profesional:professional proffesional:professional promiss:promise pronounciation:pronunciation proove:prove publically:publicly
quarentine:quarantine questionaire:questionnaire
realy:really reccomend:recommend recomend:recommend reccommend:recommend recieve:receive recieved:received reciept:receipt recieving:receiving refered:referred refering:referring referal:referral relevent:relevant religous:religious remeber:remember rember:remember remeberance:remembrance repitition:repetition requirment:requirement requirments:requirements resistence:resistance responsability:responsibility responsable:responsible responce:response restaraunt:restaurant resturant:restaurant rythm:rhythm
scedule:schedule schedual:schedule shedule:schedule secratary:secretary seperate:separate seperated:separated seperately:separately seige:siege sieze:seize similiar:similar similer:similar sincerly:sincerely speach:speech strenght:strength succesful:successful successfull:successful successfuly:successfully succesfully:successfully succede:succeed sufficent:sufficient supercede:supersede suprise:surprise suprised:surprised suprising:surprising
technicaly:technically temperture:temperature tendancy:tendency teh:the thier:their threshhold:threshold thoughout:throughout tommorow:tomorrow tommorrow:tomorrow tomorow:tomorrow tounge:tongue transfered:transferred transfering:transferring truely:truly
unecessary:unnecessary unneccessary:unnecessary unfortunatly:unfortunately unfortunatley:unfortunately unforseen:unforeseen untill:until upto:up_to usefull:useful usualy:usually utillity:utility
vaccum:vacuum vaccuum:vacuum vegatable:vegetable visable:visible wellcome:welcome whereever:wherever wich:which wierd:weird wierdly:weirdly writting:writing writen:written yeild:yield
`;
const CORRECTIONS = new Map(PAIRS.trim().split(/\s+/).map((pair) => pair.split(':')).map(([wrong, right]) => [wrong, right.replace('_', ' ')]));

// The correction for a misspelling, in the same capitals, or ''. `opens`: the word begins a
// sentence, where a capital does not mean a name.
export function commonCorrection(word, opens = false) {
  const right = CORRECTIONS.get(word.toLowerCase());
  if (!right) return '';
  if (word === word.toLowerCase()) return right === 'february' ? 'February' : right;
  if (word.length > 3 && word === word.toUpperCase()) return right.toUpperCase();
  const capital = word[0] === word[0].toUpperCase() && word.slice(1) === word.slice(1).toLowerCase();
  return capital && (opens || right === 'february') ? right[0].toUpperCase() + right.slice(1) : '';
}

export const commonMisspellings = () => [...CORRECTIONS];
