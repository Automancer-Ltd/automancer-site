import { Schema } from 'effect';

// The build embeds these literal sets in the isolated frame. This gives
// the frame the same decoder without shipping Effect to a visitor.
export const commands = Schema.Literals(['render', 'reset']);
export const messages = Schema.Literals(['loaded', 'token', 'expired', 'error']);
