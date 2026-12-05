/** OpenAI-only schemas for the existing readers. No reader or wire-field meaning is changed. */
import type { ApiProvider } from '../../shared/types.ts';
import { supportsStructuredOutput } from '../providers/api.ts';

export function usesStructuredOpenAI(cli: { provider: ApiProvider; model: string }): boolean {
  return cli.provider === 'openai' && supportsStructuredOutput(cli);
}
const text = { type: 'string' };
const optionalText = { type: ['string', 'null'] };
const strings = { type: 'array', items: text };
const object = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const SINGLE_REPLY_SCHEMA = object({
  message: text,
  questions_for_user: { type: ['array', 'null'], items: text },
  clarification: { anyOf: [object({ required: { type: 'boolean' }, questions: strings }), { type: 'null' }] },
});
export const ROUND0_SCHEMA = object({ message: text, points: { type: 'array', items: object({ claim: text, reason: optionalText, stars: { type: 'integer', enum: [1, 2, 3, 4, 5] } }) } });
export const ROUND1_SCHEMA = object({ message: text, judgements: { type: 'array', items: object({ point: text, verdict: { type: 'string', enum: ['adopt', 'conditional', 'reject'] }, reason: optionalText, same: optionalText }) } });
const SECTIONS_SCHEMA = object({ purpose: text, scope: text, untouchable: text, acceptance: strings, check_commands: strings, test_first: text, stop_conditions: text });
export const INSTRUCTION_WRITE_SCHEMA = object({ message: text, sections: SECTIONS_SCHEMA });
export const INSTRUCTION_REVIEW_SCHEMA = object({ message: text, verdict: { type: 'string', enum: ['ok', 'fix'] }, issues: strings, corrected_sections: { anyOf: [SECTIONS_SCHEMA, { type: 'null' }] } });
