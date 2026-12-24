export const parseEnv = () => ({});
export const promisify = (run) => (...values) => new Promise((resolve, reject) => { run(...values, (err, value) => (err ? reject(err) : resolve(value))); });
