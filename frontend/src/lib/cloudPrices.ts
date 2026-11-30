/**
 * The cost guide (plan Q2): rough cost of one hour-long meeting for each cloud model, from the
 * price file `src/config/cloud-prices.json`. Prices change, so the file carries the date they were
 * checked and a link to each provider's own price page. Nothing here makes a request.
 */
import prices from '@/config/cloud-prices.json';

export interface ModelPrice {
  id: string;
  /** US dollars per million input tokens */
  inPerM: number;
  /** US dollars per million output tokens */
  outPerM: number;
  /** A newer tokenizer that counts more tokens for the same text */
  tokenFactor?: number;
  recommended?: boolean;
}

export interface ProviderPrices {
  company: string;
  pricesUrl: string;
  freeTierNote?: string;
  models: ModelPrice[];
}

export const PRICES = prices as {
  checked: string;
  meeting: { inputTokens: number; outputTokens: number; note: string };
  providers: Record<string, ProviderPrices>;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function checkedDate(): string {
  const [y, m, d] = PRICES.checked.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export const providerPrices = (provider: string): ProviderPrices | null => PRICES.providers[provider] ?? null;

export function meetingCost(model: ModelPrice): number {
  const factor = model.tokenFactor ?? 1;
  const { inputTokens, outputTokens } = PRICES.meeting;
  return (factor * (inputTokens * model.inPerM + outputTokens * model.outPerM)) / 1_000_000;
}

export function formatMeetingCost(dollars: number): string {
  const rounded = Number(dollars.toPrecision(1));
  return rounded < 0.001 ? 'under $0.001' : `about $${rounded}`;
}

/** The price for a model name; a dated name ("gpt-5-nano-2025-08-07") matches its family. */
export function findPrice(provider: string, model: string): ModelPrice | null {
  const list = providerPrices(provider)?.models ?? [];
  const name = model.trim().toLowerCase().replace(/^models\//, '');
  return (
    list.find((m) => m.id === name) ??
    list
      .filter((m) => name.startsWith(`${m.id}-`) && /^(\d[\d-]*|latest|preview)$/.test(name.slice(m.id.length + 1)))
      .sort((a, b) => b.id.length - a.id.length)[0] ??
    null
  );
}

export function cheapestModel(provider: string): ModelPrice | null {
  const list = providerPrices(provider)?.models ?? [];
  return list.reduce<ModelPrice | null>((best, m) => (!best || meetingCost(m) < meetingCost(best) ? m : best), null);
}

/** One sentence for under the model picker, or null when there are no prices for the provider. */
export function costLine(provider: string, model: string): string | null {
  const cheapest = cheapestModel(provider);
  if (!cheapest) return null;
  const price = findPrice(provider, model);
  const date = `Prices checked ${checkedDate()}.`;
  const cheapestText = `Cheapest here: ${cheapest.id}, ${formatMeetingCost(meetingCost(cheapest))}.`;
  if (!price) return `No price on file for this model. ${cheapestText} ${date}`;
  const cost = formatMeetingCost(meetingCost(price));
  const lead = cost.charAt(0).toUpperCase() + cost.slice(1);
  if (price.id === cheapest.id) return `${lead} for an hour-long meeting, the cheapest here. ${date}`;
  return `${lead} for an hour-long meeting. ${cheapestText} ${date}`;
}
