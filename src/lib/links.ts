/**
 * The web pages 8th Rank opens in the browser: the Releases page (and a
 * version's own page on it), the Support page, the page saying what an error
 * report holds, and the issue an error report became. Nothing else can be opened:
 * the window's permission allows exactly these (src-tauri/capabilities/default.json,
 * tested in src-tauri/src/updates/tests.rs), and `openLink` refuses anything
 * else before asking.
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
