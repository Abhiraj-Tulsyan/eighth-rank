/**
 * The web pages 8th Rank opens in the browser: the Releases page (and a
 * version's own page on it), the Support page, the page saying what an error
 * report holds, the issue a report became, GitHub's new-issue forms filled
 * in by "Report an issue" and "Request a feature", and the sources and
 * licences named on the Credits page. Nothing else can be opened: the app's
 * `open_link` command allows exactly these (src-tauri/src/links.rs), the
 * opener's scope allows all but the forms and the credit pages
 * (src-tauri/capabilities/default.json, tested in
 * src-tauri/src/updates/tests.rs; the window never opens those through it),
 * and `openLink` refuses anything else before asking.
 */
import { commands } from "./bindings";
import { onTestReset } from "./resettable";

/** Where every version is published. */
export const RELEASES_URL = "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases";
/** Where people who like 8th Rank can support it (as in the README). */
export const SUPPORT_URL = "https://buymeacoffee.com/abhiraj_tulsyan";

export const PRIVACY_URL = "https://8thrank.app/privacy/";

/** What an error report holds (docs/error-reports.md on GitHub). */
export const ERROR_REPORTS_DOC_URL =
  "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/docs/error-reports.md";

const ISSUE_PAGE = /^https:\/\/github\.com\/Abhiraj-Tulsyan\/eighth-rank\/issues\/\d+$/;

/** GitHub's bug-report form (.github/ISSUE_TEMPLATE/bug_report.yml), before its fields. */
export const NEW_ISSUE_FORM =
  "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?template=bug_report.yml";
/** GitHub's feature-request form (.github/ISSUE_TEMPLATE/feature_request.yml), before its fields. */
export const FEATURE_REQUEST_FORM =
  "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?template=feature_request.yml";
/**
 * The longest new-issue address opened (as MAX_NEW_ISSUE_URL in
 * src-tauri/src/links.rs): GitHub answers a longer one with "414 URI Too
 * Long"; its limit is not published, and this stays well under the 8 KB many
 * servers allow. src/features/report/newIssueUrl.ts shortens the text to fit.
 */
export const MAX_NEW_ISSUE_URL = 6000;

/** A query value as src/features/report/newIssueUrl.ts writes it: letters, digits, `-._~` and `%XX` only. */
const VALUE = "(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})*";
/** `form` with exactly `fields`, in that order. */
const filledForm = (form: string, fields: string[]) =>
  new RegExp(`^${form.replace(/[.?/]/g, "\\$&")}${fields.map((name) => `&${name}=${VALUE}`).join("")}$`);
/**
 * The forms with exactly the fields "Report an issue" and "Request a feature"
 * fill in (src/features/report/newIssueUrl.ts), in that order.
 */
const NEW_ISSUE_PAGES = [
  filledForm(NEW_ISSUE_FORM, ["title", "what", "version", "os"]),
  filledForm(FEATURE_REQUEST_FORM, ["title", "problem", "idea"]),
];

/**
 * The pages the Credits page links to, exactly (src/features/credits/credits.ts;
 * the same list as CREDIT_PAGES in src-tauri/src/links.rs, both checked by
 * src/features/credits/credits.test.ts).
 */
export const CREDIT_PAGES: readonly string[] = [
  "https://creativecommons.org/licenses/by-sa/4.0/",
  "https://creativecommons.org/publicdomain/zero/1.0/",
  "https://database.lichess.org/#puzzles",
  "https://developers.cloudflare.com/realtime/",
  "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/src/assets/sounds/CREDITS.md",
  "https://github.com/CSSLab/maia3",
  "https://github.com/RustAudio/cpal",
  "https://github.com/TobTheRock/sframe-rs",
  "https://github.com/algesten/str0m",
  "https://github.com/colinmarc/pulseaudio-rs",
  "https://github.com/dignifiedquire/sonora",
  "https://github.com/eugenehp/espeak-ng-rs",
  "https://github.com/lichess-org/chess-openings",
  "https://github.com/lichess-org/chessground",
  "https://github.com/lichess-org/lila/blob/master/COPYING.md",
  "https://github.com/niklasf/chessops",
  "https://huggingface.co/Masterx/cohere-transcribe-2.0-nano-ONNX",
  "https://huggingface.co/hexgrad/Kokoro-82M",
  "https://lichess.org/broadcast",
  "https://mantine.dev",
  "https://onnxruntime.ai",
  "https://opensource.org/license/bsd-3-clause",
  "https://opensource.org/license/mit",
  "https://opus-codec.org",
  "https://react.dev",
  "https://sqlite.org",
  "https://sqlite.org/copyright.html",
  "https://stockfishchess.org",
  "https://tabler.io/icons",
  "https://tauri.app",
  "https://www.apache.org/licenses/LICENSE-2.0",
  "https://www.gnu.org/licenses/agpl-3.0.html",
  "https://www.gnu.org/licenses/gpl-3.0.html",
  "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html",
  "https://www.pgnmentor.com/files.html",
];

const RELEASE_PAGE =
  /^https:\/\/github\.com\/Abhiraj-Tulsyan\/eighth-rank\/releases\/tag\/v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** A version's own page, where its installers stay available. */
export function releasePage(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`;
}

export function isAllowedLink(url: string): boolean {
  return (
    url === RELEASES_URL ||
    url === `${RELEASES_URL}/latest` ||
    url === SUPPORT_URL ||
    url === PRIVACY_URL ||
    url === ERROR_REPORTS_DOC_URL ||
    CREDIT_PAGES.includes(url) ||
    ISSUE_PAGE.test(url) ||
    (url.length <= MAX_NEW_ISSUE_URL && NEW_ISSUE_PAGES.some((page) => page.test(url))) ||
    (RELEASE_PAGE.test(url) && !url.includes(".."))
  );
}

type Opener = (url: string) => Promise<void>;

/**
 * The system's browser, through the app's `open_link` command: it checks the
 * page again, and from a Linux AppImage starts the browser without the
 * AppImage's own library paths (src-tauri/src/links.rs).
 */
const browser: Opener = async (url) => {
  await commands.openLink(url);
};
let opener: Opener = browser;

onTestReset(() => setLinkOpener(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the browser. */
export function setLinkOpener(next: Opener | undefined): void {
  opener = next ?? browser;
}

/** Opens one of the allowed pages in the browser; anything else is refused. */
export async function openLink(url: string): Promise<void> {
  if (!isAllowedLink(url)) throw new Error(`8th Rank does not open ${url}`);
  await opener(url);
}
