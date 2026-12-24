/**
 * A problem to show to the user as it is. `ask` turns it into a question: the caller repeats
 * the request with the user's `answer`.
 */
export class UserError extends Error {
  constructor(message, { code = 'invalid', status = 400, ask = null, field = null } = {}) {
    super(message);
    this.name = 'UserError';
    this.code = code;
    this.status = status;
    this.ask = ask;
    this.field = field;
  }
}

// What the system says when something is wrong with a file, in words.
const FILE_CALLS = new Set(['open', 'read', 'write', 'mkdir', 'rename', 'copyfile', 'unlink', 'rm', 'scandir', 'stat', 'fsync', 'chmod']);
const FILE = {
  EACCES: (it) => `${it} cannot be opened or changed. Check its permissions.`,
  EPERM: (it) => `${it} cannot be opened or changed. Check its permissions.`,
  EROFS: (it) => `${it} is on a disk that nothing can be written to.`,
  EBUSY: (it) => `${it} is open in another program. Close it there first.`,
  ENOSPC: () => 'The disk is full. Nothing was saved.',
  ENOENT: (it) => `${it} cannot be found, or a folder on the way to it is missing.`,
  EEXIST: (it) => `${it} is a file, not a folder.`,
  ENOTDIR: (it) => `${it} cannot be used: a part of it is a file, not a folder.`,
  EISDIR: (it) => `${it} is a folder, not a file.`,
};

/**
 * A problem with a file as a sentence, or null when it is something else.
 *
 * @param {Error & { code?: string, syscall?: string, path?: string }} err
 * @param {string} [it]  how to call the file, where its full path is nobody's business
 */
export const fileProblem = (err, it = err?.path ?? 'A file') => (FILE_CALLS.has(err?.syscall) ? FILE[err.code]?.(it) ?? null : null);

export const notFound = (what, field = null) => new UserError(`${what} was not found. It may have been removed in another window.`, { code: 'not_found', status: 404, field });
