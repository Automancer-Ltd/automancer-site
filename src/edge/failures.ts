import { Data } from 'effect';

export class UploadFailed extends Data.TaggedError('UploadFailed') {}
export class ReportTooLarge extends Data.TaggedError('ReportTooLarge') {}
export class InvalidEnvelope extends Data.TaggedError('InvalidEnvelope') {}
export class UnsignedReport extends Data.TaggedError('UnsignedReport') {}
