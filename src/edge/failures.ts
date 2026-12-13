import { Data } from 'effect';

export class UploadFailed extends Data.TaggedError('UploadFailed') {}
export class ReportTooLarge extends Data.TaggedError('ReportTooLarge') {}
export class InvalidEnvelope extends Data.TaggedError('InvalidEnvelope') {}
export class UnsignedReport extends Data.TaggedError('UnsignedReport') {}
export class BadOrigin extends Data.TaggedError('BadOrigin') {}
export class PagesUnavailable extends Data.TaggedError('PagesUnavailable') {}
export class InvalidReleaseToken extends Data.TaggedError('InvalidReleaseToken') {}
export class UnauthorizedWorkflow extends Data.TaggedError('UnauthorizedWorkflow') {}
export class PurgeNotConfigured extends Data.TaggedError('PurgeNotConfigured') {}
