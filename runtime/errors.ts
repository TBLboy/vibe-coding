export class VibeCliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly details?: unknown;

  constructor(code: string, message: string, exitCode = 2, details?: unknown) {
    super(message);
    this.name = "VibeCliError";
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
