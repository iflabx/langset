import {
  PublicationCapacityError,
  PublicationIntegrityError,
} from "../runtime/job.js";

export function publicationCapacityError({
  exceededDimension,
  actual,
  limit,
  retry,
  object = undefined,
  ...details
}: {
  exceededDimension: string;
  actual: unknown;
  limit: unknown;
  retry: string;
  object?: { type: string; id?: string };
} & Record<string, unknown>) {
  const measurement = {
    ...details,
    valid: false,
    errorCode: "publication_capacity_exceeded",
    capacityBlock: true,
    object: object ?? { type: "candidate_snapshot" },
    blockingPhase: "publication_transaction",
    exceededDimension,
    actual,
    limit,
    retry,
  };
  return new PublicationCapacityError({
    ...measurement,
    errors: [{ code: measurement.errorCode, ...measurement }],
  });
}

export function publicationIntegrityError({
  code,
  retry,
  object = undefined,
  ...details
}: {
  code: string;
  retry: string;
  object?: { type: string; id?: string };
} & Record<string, unknown>) {
  const measurement = {
    ...details,
    valid: false,
    errorCode: code,
    object: object ?? { type: "candidate_snapshot" },
    blockingPhase: "publication_transaction",
    retry,
  };
  return new PublicationIntegrityError(code, {
    ...measurement,
    errors: [{ code, ...measurement }],
  });
}
