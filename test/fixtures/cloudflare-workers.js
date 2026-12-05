// Stand-in for the 'cloudflare:workers' module so worker.js can be tested in Node.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
