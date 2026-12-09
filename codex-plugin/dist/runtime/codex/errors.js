export class VibeCliError extends Error {
    code;
    exitCode;
    details;
    constructor(code, message, exitCode = 2, details) {
        super(message);
        this.name = "VibeCliError";
        this.code = code;
        this.exitCode = exitCode;
        this.details = details;
    }
}
export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
