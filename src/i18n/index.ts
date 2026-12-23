import { createTranslator, en as uiEn, type Translator } from "@hostry/ui-kit";
import { en } from "./en";

export { en };

/**
 * +40% pseudo-locale for layout checks (UX-26, ui-kit rule 1): the English text padded by 40%, placeholders untouched. It
 * stands in for the longer Tamil and Malayalam labels; it is not a translation and is reachable only in dev and demo builds.
 */
export function pseudo(text: string): string {
  const extra = Math.ceil(text.length * 0.4);
  return `${text} ${"~~~~ ".repeat(Math.ceil(extra / 5)).slice(0, extra).trimEnd()}`;
}

/** English now; Tamil and Malayalam catalogues are added here when the founder confirms them (keys are the contract). */
export function createAppTranslator(o: { pseudo?: boolean } = {}): Translator {
  const all: Record<string, string> = { ...uiEn, ...en };
  return createTranslator({ en: o.pseudo ? Object.fromEntries(Object.entries(all).map(([k, v]) => [k, pseudo(v)])) : all });
}
