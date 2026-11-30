export interface Job {
  id: string;
  kind: string;
  project_id: string;
  actor_id: string;
  payload: Record<string, string>;
  status?: string;
  lease_owner?: string;
  attempt?: number;
}

export class JobCancelledError extends Error {
  readonly code = "job_cancel_requested";

  constructor() {
    super("job_cancel_requested");
  }
}

export class PermanentJobError extends Error {
  constructor(
    message: string,
    readonly code = "job_failed",
  ) {
    super(message);
  }
}

export class CandidateValidationError extends Error {
  constructor(readonly report: Record<string, unknown>) {
    super("candidate_validation_failed");
  }
}

export class PublicationCapacityError extends Error {
  readonly code = "publication_capacity_exceeded";

  constructor(readonly report: Record<string, unknown>) {
    super("publication_capacity_exceeded");
  }
}

export class PublicationIntegrityError extends Error {
  constructor(
    readonly code: string,
    readonly report: Record<string, unknown>,
  ) {
    super(code);
  }
}
