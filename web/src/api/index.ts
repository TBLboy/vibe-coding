/** Application API composition root. Production uses the same-origin BFF only. */
export { api } from './real';
export { isTask, sourceView } from './contracts';
export type { WorkbenchApi } from './contracts';
