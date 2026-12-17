import type { Page } from "@playwright/test";

export function capture(serial: string, page: Page, name: string, systemDialog?: boolean): Promise<void>;
