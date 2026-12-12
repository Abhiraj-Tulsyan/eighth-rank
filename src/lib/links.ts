/**
 * The web pages 8th Rank opens in the browser: the Releases page (and a
 * version's own page on it), the Support page, the page saying what an error
 * report holds, the issue a report became, and GitHub's new-issue forms filled
 * in by "Report an issue" and "Request a feature". Nothing else can be opened:
 * the app's `open_link` command allows exactly these (src-tauri/src/links.rs),
 * the opener's scope allows all but the forms
 * (src-tauri/capabilities/default.json, tested in
 * src-tauri/src/updates/tests.rs; the window never opens a form through it),
 * and `openLink` refuses anything else before asking.
 */
import { commands } from "./bindings";
import { onTestReset } from "./resettable";

/** Where every version is published. */
export const RELEASES_URL = "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases";
/** Where people who like 8th Rank can support it (as in the README). */
export const SUPPORT_URL = "https://buymeacoffee.com/abhiraj_tulsyan";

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
    url === ERROR_REPORTS_DOC_URL ||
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
