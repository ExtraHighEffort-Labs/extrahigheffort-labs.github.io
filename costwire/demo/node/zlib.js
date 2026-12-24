// Nothing is packed on its way from one part of a browser to another.
export const gzip = (bytes, options, done) => done(null, bytes);
