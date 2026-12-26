// Words that are right in today's work writing but missing from general dictionaries, and the
// judgement of whether an unknown capitalised word is a name or a misspelling.
import { spellingDistance } from './spelling-selection.js';

const TERMS = new Set(`
admin admins analyses adblock airdrop analytics android ansible antivirus api apis app apps async auth authn authz autocomplete autofill autosave aws azure
backend backends backlog backlogs backlink backlinks badge balancer bandwidth bash bcrypt beta bios bitbucket bitcoin blockchain blog blogs bluetooth bool boolean boilerplate bootstrap bot bots breadcrumb breadcrumbs breakpoint breakpoints browser bugfix bugfixes bundler
cdn celery changelog changelogs chatbot chatbots chatgpt checkbox checkboxes checkout checksum chromebook chromium ci cli clickable clickup cloudflare cloudfront codebase codebases codec config configs cooldown copilot cors cron crons cronjob crypto css csv ctr cta customizable cyber cybersecurity
dashboard dashboards databricks dataset datasets datetime dayjs debounce debug debugger decrypt dedupe deepmind deno dependabot deploy deploys deployable deployment deployments deprecate deprecated deserialize dev devs devops devtools dev-server discord discoverability django dkim dmarc dns docker dockerfile dockerfiles docs dom dotenv downtime dropbox dropdown dropdowns dto
ebook ebooks ecommerce ec2 elasticsearch electron emoji emojis encrypt endpoint endpoints enum enums env envs esbuild eslint ethereum etl
facebook failover fallback favicon fastapi ffmpeg figma filename filenames filepath filesystem filetype fintech firebase firefox firewall firewalls firmware flexbox flowchart freelancer freelancers freemium frontend frontends fullscreen fullstack
gantt gateway gcp geolocation gif gifs git github gitignore gitlab gmail golang google grafana graphql grpc gui
hackathon hacktoberfest hamburger hardcode hardcoded hashmap hashtag hashtags heroku hetzner homepage homescreen hostname hostnames hotfix hotfixes hotkey hotkeys hubspot html http https hubspot hyperlink hyperlinks
iframe iframes ide influencer infographic instagram intellij interop invoicing ios ip ipad iphone iphones iot isp
javascript jenkins jest jira jpeg jpg jquery json jsx jwt
kafka kanban keycloak keyframe keyframes kotlin kpi kpis kubectl kubernetes
lambda laravel latency leaderboard lifecycle lightbox linkedin linter linters linux localhost localstorage lockfile login logins logout lookup lossless
macbook macos mailchimp malware markdown matplotlib mariadb metadata metaverse microservice microservices microsoft middleware middlewares minified minify mixin mockup mockups modal modals mongodb mongo monorepo mutex mvp mysql
namespace namespaces capita navbar nestjs netflix netlify netsuite newsfeed newsletter nextjs nginx node nodejs notion npm ok nullable nuxt numpy
oauth offboarding offline onboard onboarded onboarding onclick onedrive online onnx openai opensource optimizer orm outro overclock
paginate paginated pagination paralegal param params parser parsers passphrase passkey passkeys passwordless pastebin payload payloads payoneer paypal paywall pdf pdfs perplexity phishing php pinterest pipeline pipelines pixelated placeholder placeholders playlist playlists playstation playwright plugin plugins png podcast podcasts polyfill popup popups postgres postgresql postman powerpoint preload prepend prettier presale prod profiler prometheus proxied proxies proxy pseudocode pubsub pytest python pytorch
qa qr quickbooks quickstart
rabbitmq ransomware readme readmes realtime rebase rebased rebasing rebrand reddit redeploy redeployed redeploying redis redux refactor refactored refactoring refactors regex regexes reimagine renderer repo repos reproducible rerender rerun reschedule reskill reskilling responsive retina retweet roadmap roadmaps rollout rollouts router rss runbook runbooks runtime runtimes
saas salesforce sandbox sandboxed sass scalable screenshot screenshots screenshare screencast scroll scrollable scrollbar scrollbars scrum sdk sdks selfie selfies semver sendgrid sentry seo serverless serializer sharepoint shopify sidebar sidebars signup signups skype slack slackbot sla slas smartphone smartphones smartwatch smtp snapchat snapshot snapshots snippet snippets softphone solopreneur spam spammer spotify sql sqlite squarespace ssd ssh ssl sso stackoverflow stakeholder stakeholders standup standups startup startups stderr stdin stdout storefront stripe stylesheet stylesheets subdomain subdomains subdirectory subfolder subfolders submenu substring subquery sudo supabase svelte svg symlink sync synced syncing sysadmin
tailwind taskbar telehealth teardown telemetry templated tensorflow terraform testnet textarea textbox thread threadpool throughput thumbnail thumbnails ticketing tiktok timeframe timeframes timeline timelines timeout timeouts timesheet timesheets timestamp timestamps timezone timezones tls tmux todo todos toggle toolbar toolbars toolchain toolkit toolkits tooltip tooltips touchpoint touchpoints touchscreen trello twilio twitter typeahead typescript typeform
ubuntu ui uis unbox uncheck uncommitted uninstall unix unmute unpublish unsubscribe upsell upskill upskilling uptime upvote uri url urls usb username usernames utf util utils uuid ux
validator vercel vim virtualenv vite vitest vlog vlogs voicemail vpn vpns vps vscode vue vuejs
walkthrough walkthroughs watchlist waitlist webapp webapps webcam webcams webhook webhooks webinar webinars webpack webpage webpages websocket websockets whatsapp whiteboard whitelist whitelisted whitepaper whitespace widget widgets wifi wiki wikis wireframe wireframes wireshark wordpress workflow workflows workspace workspaces
xcode xml yaml yarn youtube youtuber zapier zendesk zero-day zip zipped zoho zoom zoomed zsh
payslip payslips dropshipping rickshaw lakh lakhs crore crores biryani chai eid iftar halal
`.trim().split(/\s+/));

// Technical nouns and verbs take ordinary endings: "refactored", "webhooks".
export function isKnownTerm(word) {
  const lower = word.toLowerCase().replace(/['’]s$/, '');
  if (TERMS.has(lower)) return true;
  return [/s$/, /es$/, /ed$/, /d$/, /ing$/].some((ending) => ending.test(lower) && TERMS.has(lower.replace(ending, '')));
}

// "organise" and "organize", "behaviour" and "behavior": one word in two varieties of English.
const plainSpelling = (word) => word.toLowerCase().replace(/is(?=e|ing|ation)/g, 'iz').replace(/ys(?=e|ing)/g, 'yz').replace(/our/g, 'or').replace(/ae|oe/g, 'e').replace(/oeu/g, 'eu')
  .replace(/ll/g, 'l').replace(/re(?=s?$|d$)/g, 'er').replace(/c(?=es?$)/g, 's').replace(/ogue/g, 'og').replace(/mme(?=s?$)/g, 'm').replace(/ou/g, 'o').replace(/que(?=s?$)/g, 'ck');
export const isSpellingVariant = (a, b) => a.toLowerCase() !== b.toLowerCase() && plainSpelling(a) === plainSpelling(b);

// A capitalised word the dictionary does not know is normally a name. It counts as a misspelling
// only when a common word is very close: a dropped or doubled letter, two letters swapped, or, in
// a longer word, one or two such slips. `commonness` gives how often a word is used (0 = unknown).
const COMMON = 2_000_000;
export function isLikelyName(word, candidates, commonness) {
  if (!/^\p{Lu}/u.test(word)) return false;
  if (/^\p{Lu}+$/u.test(word) || /\p{Ll}\p{Lu}/u.test(word)) return true;
  const lower = word.toLowerCase().replace(/['’]s$/, '');
  const limit = lower.length <= 4 ? 0.5 : lower.length <= 6 ? 0.76 : lower.length <= 8 ? 1.6 : 2.1;
  return !candidates.some((candidate) => {
    const other = candidate.toLowerCase();
    return /^[a-z]+(?:['’][a-z]+)?$/.test(other) && (commonness(other) >= COMMON || /['’]/.test(other)) && other[0] === lower[0] && spellingDistance(lower, other) <= limit;
  });
}
