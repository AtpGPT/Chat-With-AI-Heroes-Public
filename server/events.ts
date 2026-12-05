import type { ServerResponse } from "node:http";

export type AppEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "conversations" }
  | { type: "run"; conversationId: string; turnId: string; vendor: string; state: "started" | "finished" }
  | { type: "auth" };

/** Fan-out of small invalidation events to connected browsers over Server-Sent Events. */
export class EventHub {
  #clients = new Set<ServerResponse>();
  #authorized = new Map<ServerResponse,()=>boolean>();
  #heartbeat: NodeJS.Timeout;

  constructor() {
    this.#heartbeat = setInterval(() => {
      for (const client of this.#clients) {if(!this.#authorized.get(client)?.()){client.end();continue;}client.write(": ping\n\n");}
    }, 25000);
    this.#heartbeat.unref();
  }

  attach(res: ServerResponse, authorized:()=>boolean = ()=>true): void {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    this.#clients.add(res);
    this.#authorized.set(res,authorized);
    res.on("close", () => {this.#clients.delete(res);this.#authorized.delete(res);});
  }

  emit(event: AppEvent): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.#clients) {if(!this.#authorized.get(client)?.()){client.end();continue;}client.write(payload);}
  }

  disconnect():void {for(const client of this.#clients)client.end();this.#clients.clear();this.#authorized.clear();}

  close(): void {
    clearInterval(this.#heartbeat);
    this.disconnect();
  }
}
