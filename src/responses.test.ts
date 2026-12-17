import { describe, expect, it } from "bun:test";
import { getResponse, http, HttpResponse, type RequestHandler } from "msw";
import { createAnswerHandler, createMockHandler } from "./index.js";

const origin = "https://api.example.com";
const json = (data: unknown) => Promise.resolve({ default: data });

// The real MSW finds the handler and runs it; index.test.ts covers what is passed to it
const send = async (handlers: RequestHandler[], path = "/client", init?: RequestInit) => {
  const url = path.startsWith("https://") ? path : `${origin}${path}`;
  const response = await getResponse(handlers, new Request(url, init));
  if (!response) {
    throw new Error(`No handler responded to ${url}`);
  }
  return { status: response.status, type: response.headers.get("content-type"), text: await response.text(), response };
};

const { mock } = createMockHandler({
  mocks: {
    "/client/GET": json({ name: "John", status: 404, tags: ["a"] }),
    "/client/PATCH": json({ patched: true }),
    "/nothing/GET": json(null),
  },
  origin,
});

describe("a modifier", () => {
  it("sends the returned JSON with status 200, also when it has a status of its own", async () => {
    const { status, text } = await send([mock.get("/client", (client) => ({ ...client, name: "Jane" }))]);
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ name: "Jane", status: 404, tags: ["a"] });
  });

  it("gets its own copy of the JSON for every request", async () => {
    const handler = mock.get<{ tags: string[] }>("/client", (client) => {
      client.tags.push("b");
      return client.tags;
    });
    expect((await send([handler])).text).toBe('["a","b"]');
    expect((await send([handler])).text).toBe('["a","b"]');
    expect(JSON.parse((await send([mock.get("/client")])).text).tags).toEqual(["a"]);
  });

  it("may be async", async () => {
    const changed = await send([mock.get("/client", async ({ name }) => ({ name }))]);
    expect([changed.status, changed.text]).toEqual([200, '{"name":"John"}']);

    const replied = await send([mock.get("/client", async ({ name }, reply) => reply({ name }, { status: 400 }))]);
    expect([replied.status, replied.text]).toEqual([400, '{"name":"John"}']);
  });

  it("gets a mock that cannot be copied as it is", async () => {
    const { mock: handwritten } = createMockHandler({
      mocks: { "/client/GET": json({ name: "John", greet: () => "Hi" }) },
      origin,
    });
    const { status, text } = await send([
      handwritten.get("/client", (client) => ({ ...client, said: client.greet() })),
    ]);
    expect([status, text]).toEqual([200, '{"name":"John","said":"Hi"}']);
  });

  it("that throws fails with its own error, which MSW turns into a 500, and not as a missing mock", async () => {
    const handlers = [
      mock.get("/client", () => {
        throw new Error("no such field");
      }),
      http.get(`${origin}/client`, () => HttpResponse.text("next")),
    ];
    const failure = await send(handlers).catch((error: unknown) => error);
    expect(failure).toEqual(new Error("no such field"));
  });
});

describe("reply", () => {
  it("sends the JSON with a status and headers", async () => {
    const { status, text, response } = await send([
      mock.get("/client", ({ name }, reply) => reply({ name }, { status: 400, headers: { "X-Reason": "age" } })),
    ]);
    expect(status).toBe(400);
    expect(text).toBe('{"name":"John"}');
    expect(response.headers.get("x-reason")).toBe("age");
    expect(response.headers.get("content-type")).toBe("application/json");
  });

  it("without JSON sends an empty body", async () => {
    const { status, text, type } = await send([
      mock.get("/client", (_client, reply) => reply(undefined, { status: 401 })),
    ]);
    expect([status, text, type]).toEqual([401, "", null]);
    expect((await send([mock.get("/client", (_client, reply) => reply(undefined, { status: 204 }))])).status).toBe(204);
  });

  it("keeps null as JSON", async () => {
    const { status, text } = await send([mock.get("/client", (_client, reply) => reply(null))]);
    expect([status, text]).toEqual([200, "null"]);
  });

  it.each([
    ["text", "<p>Terms</p>"],
    ["bytes", new TextEncoder().encode("<p>Terms</p>")],
  ])("sends a body of %s instead of the JSON", async (_name, body) => {
    const { status, text, type } = await send([
      mock.get("/client", (client, reply) => reply(client, { body, headers: { "Content-Type": "text/html" } })),
    ]);
    expect([status, text, type]).toEqual([200, "<p>Terms</p>", "text/html"]);
  });

  it("is asked again for every request", async () => {
    let signedIn = false;
    const handler = mock.get("/client", (client, reply) => (signedIn ? client : reply(undefined, { status: 401 })));
    expect((await send([handler])).status).toBe(401);
    signedIn = true;
    expect((await send([handler])).status).toBe(200);
  });
});

describe("a mock", () => {
  it("serves PATCH", async () => {
    expect((await send([mock.patch("/client")], "/client", { method: "PATCH" })).text).toBe('{"patched":true}');
  });

  it("serves null", async () => {
    expect((await send([mock.get("/nothing")], "/nothing")).text).toBe("null");
  });

  it("without a file leaves the request to the next handler", async () => {
    const { mock: broken } = createMockHandler({
      mocks: { "/client/GET": Promise.reject(new Error("no file")) },
      origin,
    });
    const next = http.get(`${origin}/client`, () => HttpResponse.text("next"));
    expect((await send([broken.get("/client"), next])).text).toBe("next");
  });
});

describe("createAnswerHandler", () => {
  it("asks for every method and path of its origins, the root included", async () => {
    const asked: string[] = [];
    const handler = createAnswerHandler([origin, "https://search.example.com"], ({ method, url }) => {
      asked.push(`${method} ${url}`);
      return { status: 200, json: { ok: true } };
    });
    expect((await send([handler], "/client/?page=2")).text).toBe('{"ok":true}');
    await send([handler], "", { method: "DELETE" });
    await send([handler], "https://search.example.com/company", { method: "POST" });

    expect(asked).toEqual([
      `GET ${origin}/client/?page=2`,
      `DELETE ${origin}/`,
      "POST https://search.example.com/company",
    ]);
  });

  it("sends a status, an empty body, headers and a document", async () => {
    expect(await send([createAnswerHandler([origin], () => ({ status: 401 }))])).toMatchObject({
      status: 401,
      text: "",
    });
    const pdf = { status: 200, body: new TextEncoder().encode("%PDF"), headers: { "Content-Type": "application/pdf" } };
    expect(await send([createAnswerHandler([origin], async () => pdf)])).toMatchObject({
      status: 200,
      text: "%PDF",
      type: "application/pdf",
    });
  });

  it("passes what the app sent: JSON, other text or nothing", async () => {
    const sent: unknown[] = [];
    const handler = createAnswerHandler([origin], ({ body }) => {
      sent.push(body);
      return { status: 200 };
    });
    await send([handler], "/client", { method: "POST", body: '{"age":17}' });
    await send([handler], "/client", { method: "POST", body: "age=17" });
    await send([handler]);
    expect(sent).toEqual([{ age: 17 }, "age=17", undefined]);
  });

  it("without an answer leaves the request to the next handler", async () => {
    const handler = createAnswerHandler([origin], () => undefined);
    expect((await send([handler, mock.get("/client")])).status).toBe(200);
  });

  it.each([
    "https://api-example.com/client",
    "https://api.example.com.evil.test/client",
    "http://api.example.com/client",
    "https://api.example.com:8080/client",
  ])("does not match %s, so MSW still reports it as unhandled", async (url) => {
    const handler = createAnswerHandler([origin], () => ({ status: 200 }));
    expect(await handler.run({ request: new Request(url), requestId: "1" })).toBeNull();
  });

  it.each(["api.example.com", "api.example.com:8080", "localhost:3000", "file:///mocks"])(
    "fails at once for the origin %s",
    (invalid) => {
      expect(() => createAnswerHandler([origin, invalid], () => undefined)).toThrow(`Invalid origin "${invalid}"`);
    }
  );
});
