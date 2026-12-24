// The words shown for ids stored in the database.

export const ENVIRONMENT_NAMES = { production: 'Production', staging: 'Staging', development: 'Development' };
export const CLASS_NAMES = { reported: 'Reported', allocated: 'Allocated', estimated: 'Estimated', incomplete: 'Incomplete', manual: 'Manual' };
export const CLASS_ABOUT = {
  reported: 'Stated by the provider in its billing data.',
  allocated: 'A stated total, divided by usage records.',
  estimated: 'Worked out from something else, like a falling balance or a published price.',
  incomplete: 'A minimum. Part of it could not be read.',
  manual: 'Entered by you, or read from a file you chose.',
};
export const GAP_NAMES = { missing: 'not read', partial: 'known only in part', untracked: 'before the first reading', unfiled: 'not in a file' };
export const KIND_NAMES = { usage: 'Usage', fee: 'Fees', purchase: 'One-time purchases', tax: 'Tax', discount: 'Discounts', credit: 'Credits', refund: 'Refunds', adjustment: 'Adjustments', fixed: 'Fixed costs', memo: 'For information' };
export const CATEGORY_NAMES = {
  hosting: 'Hosting', server: 'Dedicated servers', domain: 'Domains', certificate: 'Certificates', software: 'Software', database: 'Databases', email: 'Email',
  proxy: 'Proxies', ai: 'AI subscriptions', monitoring: 'Monitoring', storage: 'Storage', purchase: 'One-time purchases', other: 'Other',
};
export const SOURCE_NAMES = {
  project: 'Project', workspace: 'Workspace', api_key: 'API key', subaccount: 'Subaccount', domain: 'Domain', service: 'Service', instance: 'Instance',
  repository: 'Repository', app: 'App', site: 'Site', team: 'Team', user: 'User', account: 'Account', tag: 'Tag', model: 'Model', deployment: 'Deployment',
  endpoint: 'Endpoint', pod: 'Pod', cluster: 'Cluster', volume: 'Volume', product: 'Product', none: 'Not split',
};
