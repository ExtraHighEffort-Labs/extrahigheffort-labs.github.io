const tidy = (text) => {
  const out = [];
  for (const part of text.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return `${text.startsWith('/') ? '/' : ''}${out.join('/')}`;
};
const join = (...parts) => tidy(parts.join('/'));
const dirname = (file) => file.replace(/\/[^/]*$/, '') || '/';
const basename = (file) => file.replace(/^.*\//, '');

export default { join, resolve: join, dirname, basename, sep: '/' };
