// Minimal types for the Cloudflare runtime module, so tsc can check worker.js without extra packages.
declare module 'cloudflare:workers' {
  export class DurableObject<Env = any> {
    constructor(ctx: any, env: Env);
    ctx: any;
    env: Env;
  }
}
