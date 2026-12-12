/** Types for codes.mjs. */
export const ALPHABET: string;
export function codeValues(code: string): number[] | null;
export function luhn32Valid(values: number[]): boolean;
export function codeValid(code: string): boolean;
export function formatCode(values: number[]): string;
export function wrongCodeFor(code: string): string;
