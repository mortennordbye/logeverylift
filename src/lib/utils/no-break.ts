/**
 * Line breaks that keep numbers readable on a 320 px phone: a no-break space
 * between a number (or a percentage or zone) and its unit, month or threshold
 * ("40 min", "20 Nov", "45-54% FTP", "Z1 HR", "2 programs"), and between HR or NP and the
 * number after it ("HR 149", "NP 182 W"), a weekday and its date ("Tue 15 Dec"), a no-break hyphen inside a range
 * ("80-90"), no-break spaces around an arrow between two numbers ("80 → 70 kg")
 * and inside an RIR list ("RIR 2, 2, 2"), and a no-break space before a middle
 * dot, so no line starts with one. For display only: stored and sent text keeps
 * plain characters.
 */

const UNIT_AFTER_NUMBER = /([\d%]) (?=(?:W|bpm|rpm|spm|min|s|m|km|kg|FTP|HR|programs?|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b)/g;
const LABEL_BEFORE_NUMBER = /\b(HR|NP|Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?=\d)/g;

export function keepUnits(text: string): string {
  return text
    .replace(UNIT_AFTER_NUMBER, "$1 ")
    .replace(LABEL_BEFORE_NUMBER, "$1 ")
    .replace(/(\d)-(?=\d)/g, "$1‑")
    .replace(/(\d) → (?=\d)/g, "$1 → ")
    .replace(/\bRIR \d+(?:, \d+)*/g, (list) => list.replaceAll(" ", " "))
    .replaceAll(" · ", " · ");
}
