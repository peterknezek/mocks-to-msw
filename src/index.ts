import { http, HttpResponse, type JsonBodyType } from "msw";

type SupportedMethods = Extract<keyof typeof http, "get" | "post" | "put" | "patch" | "delete">;
type Method = Uppercase<SupportedMethods>;
type Path = `${string}/${Method}`;

/**
 * Extracts the base URL from a path by removing the method suffix
 */
type ExtractBaseUrl<T extends Path> = T extends `${infer U}/${Method}` ? U : never;

/**
 * Maps methods to their allowed paths
 */
type MethodToPath<P extends Path> = {
  [M in Method]: ExtractBaseUrl<Extract<P, `${string}/${M}`>>;
};

export interface ReplyOptions {
  /**
   * HTTP status of the response, 200 by default.
   */
  status?: number;
  headers?: Record<string, string>;
  /**
   * Sent instead of the JSON, for example a PDF or HTML. Set its `Content-Type` in `headers`.
   */
  body?: string | Uint8Array;
}

/**
 * What `reply` returns. A class, so that it cannot be mistaken for JSON with a `status` of its own.
 */
class Reply {
  constructor(
    readonly json: unknown,
    readonly options: ReplyOptions
  ) {}
}

/**
 * Creates the whole response, where the JSON alone is not enough.
 * Without `json` and `body` the response is empty.
 */
export type ReplyFn = (json?: unknown, options?: ReplyOptions) => Reply;

const reply: ReplyFn = (json, options = {}) => new Reply(json, options);

const toResponse = (json: unknown, { status = 200, headers, body }: ReplyOptions) =>
  json === undefined || body !== undefined
    ? new HttpResponse((body ?? null) as BodyInit | null, { status, headers })
    : HttpResponse.json(json as JsonBodyType, { status, headers });

/**
 * Function that modifies the response data.
 * It returns the new JSON, or `reply(json, { status, headers, body })` for the whole response. It may be async.
 */
type ModifierFn<R> = (json: R, reply: ReplyFn) => any;

type MockImport = Promise<{ default: any }>;

type MocksRequestReturn = ReturnType<typeof http.get>;

/**
 * A copy, because a modifier may change the JSON in place and the next request reads it again.
 * Generated mocks can always be copied; a handwritten one with a function cannot, and is passed as it is.
 */
const copyOf = (json: any) => {
  try {
    return structuredClone(json);
  } catch {
    return json;
  }
};

const createMocksRequest =
  <P extends Path>(options: CreateMockHandlerOptions<P>) =>
  <Res>(method: Method, pathname: string, modifier?: ModifierFn<Res>) => {
    const { mocks, debug, origin } = options;
    const getMock = async () => {
      let data: any;
      try {
        const mockPath = `${pathname}/${method}` as P;
        data = await mocks[mockPath].then((res) => res.default);
        if (debug) {
          console.info(`[mocks-to-msw] Mock file was loaded. [${method}]: "${pathname}"`);
        }
      } catch (error) {
        if (debug) {
          console.error(`[mocks-to-msw] Mock file was not found. [${method}]: "${pathname}"`, error);
        }
        return;
      }

      if (typeof modifier !== "function") {
        return HttpResponse.json(data);
      }

      // An error in the modifier is left to MSW, which logs it and responds with 500.
      const result = await modifier(copyOf(data), reply);
      return result instanceof Reply ? toResponse(result.json, result.options) : HttpResponse.json(result);
    };

    // Construct the URL from the given pathname and domain.
    const url = ((): string => {
      if (origin) {
        try {
          return new URL(pathname, origin).href;
        } catch (e) {
          if (debug) {
            console.error(
              `[mocks-to-msw] Invalid URL. The provided option for a createMockHandler, the URL's origin, has the issue. Values: [origin]: "${origin}" [pathname]: "${pathname}"`,
              e
            );
          }
          return pathname;
        }
      }
      return pathname;
    })();

    switch (method) {
      case "GET":
        return http.get(url, getMock);
      case "POST":
        return http.post(url, getMock);
      case "PUT":
        return http.put(url, getMock);
      case "PATCH":
        return http.patch(url, getMock);
      case "DELETE":
        return http.delete(url, getMock);
      default:
        throw new Error(`Invalid method: ${String(method satisfies never)}`);
    }
  };

type MockNamespace<P extends Path> = {
  get: <ResponseType = Record<string, any>>(
    uri: MethodToPath<P>["GET"],
    modifier?: ModifierFn<ResponseType>
  ) => MocksRequestReturn;
  post: <ResponseType = Record<string, any>>(
    uri: MethodToPath<P>["POST"],
    modifier?: ModifierFn<ResponseType>
  ) => MocksRequestReturn;
  put: <ResponseType = Record<string, any>>(
    uri: MethodToPath<P>["PUT"],
    modifier?: ModifierFn<ResponseType>
  ) => MocksRequestReturn;
  patch: <ResponseType = Record<string, any>>(
    uri: MethodToPath<P>["PATCH"],
    modifier?: ModifierFn<ResponseType>
  ) => MocksRequestReturn;
  delete: <ResponseType = Record<string, any>>(
    uri: MethodToPath<P>["DELETE"],
    modifier?: ModifierFn<ResponseType>
  ) => MocksRequestReturn;
};

const createMockNamespace = <P extends Path>(options: CreateMockHandlerOptions<P>): MockNamespace<P> => {
  const mocksRequest = createMocksRequest(options);
  return {
    /**
     * Mocks a GET request to the given URI.
     * @param uri The URI to intercept.
     * @param modifier A function that modifies the response data.
     * @example
     * ```ts
     * mock.get('/api/user')
     * mock.get('/api/user', (json) => ({ ...json, data: 'modified' }))
     * mock.get('/api/user', (json, reply) => reply({ ...json, data: 'modified' }, { status: 400 }))
     * mock.get('/api/user', (_json, reply) => reply(undefined, { status: 401 }))
     * ```
     */
    get: <ResponseType = Record<string, any>>(uri: MethodToPath<P>["GET"], modifier?: ModifierFn<ResponseType>) =>
      mocksRequest("GET", uri, modifier),
    /**
     * Mocks a POST request to the given URI.
     * @param uri The URI to intercept.
     * @param modifier A function that modifies the response data.
     * @example
     * ```ts
     * mock.post('/api/user')
     * mock.post('/api/user', (json) => ({ ...json, data: 'modified' }))
     * ```
     */
    post: <ResponseType = Record<string, any>>(uri: MethodToPath<P>["POST"], modifier?: ModifierFn<ResponseType>) =>
      mocksRequest("POST", uri, modifier),
    /**
     * Mocks a PUT request to the given URI.
     * @param uri The URI to intercept.
     * @param modifier A function that modifies the response data.
     * @example
     * ```ts
     * mock.put('/api/user')
     * mock.put('/api/user', (json) => ({ ...json, data: 'modified' }))
     * ```
     */
    put: <ResponseType = Record<string, any>>(uri: MethodToPath<P>["PUT"], modifier?: ModifierFn<ResponseType>) =>
      mocksRequest("PUT", uri, modifier),
    /**
     * Mocks a PATCH request to the given URI.
     * @param uri The URI to intercept.
     * @param modifier A function that modifies the response data.
     * @example
     * ```ts
     * mock.patch('/api/user')
     * mock.patch('/api/user', (json) => ({ ...json, data: 'modified' }))
     * ```
     */
    patch: <ResponseType = Record<string, any>>(uri: MethodToPath<P>["PATCH"], modifier?: ModifierFn<ResponseType>) =>
      mocksRequest("PATCH", uri, modifier),
    /**
     * Mocks a DELETE request to the given URI.
     * @param uri The URI to intercept.
     * @param modifier A function that modifies the response data.
     * @example
     * ```ts
     * mock.delete('/api/user')
     * mock.delete('/api/user', (json) => ({ ...json, data: 'modified' }))
     * ```
     */
    delete: <ResponseType = Record<string, any>>(uri: MethodToPath<P>["DELETE"], modifier?: ModifierFn<ResponseType>) =>
      mocksRequest("DELETE", uri, modifier),
  };
};

interface CreateMockHandlerOptions<Paths extends Path> {
  /**
   * A record of mock imports for each path.
   * @example
   * ```ts
   * const mocks = {
   *   '/api/user/GET': import('./api/user/GET.json'),
   *   '/api/user/POST': import('./api/user/POST.json'),
   * } as const;
   * ```
   */
  mocks: Record<Paths, MockImport>;
  /**
   * A flag to enable debug logs.
   */
  debug?: boolean;
  /**
   * Origin of the URL, that is its scheme, its domain and its port.
   * @example "https://api.example.com"
   */
  origin?: string;
}

/**
 * Creates a mock handler with the given options.
 * @param options The options to create a mock handler.
 * @example
 * ```ts
 * const mocks = {
 *   '/api/user/GET': import('./api/user/GET.json'),
 *   '/api/user/POST': import('./api/user/POST.json'),
 * } as const;
 *
 * const { mock } = createMockHandler<keyof typeof mocks>({
 *   mocks,
 * });
 * ```
 */
export const createMockHandler = <P extends Path>(options: CreateMockHandlerOptions<P>) => ({
  /**
   * A namespace to intercept and mock HTTP requests.
   *
   * @example
   * ```ts
   * mock.get('/api')
   * mock.post('/api/:id', modifier)
   * ```
   */
  mock: createMockNamespace(options),
});

/**
 * The whole response to one request. Without `json` and `body` it is empty.
 */
export interface Answer extends ReplyOptions {
  status: number;
  json?: unknown;
}

/**
 * Decides the response to a request. Without an answer, the request goes on to the next handler.
 */
export type AnswerRequest = (request: {
  method: string;
  /** The whole URL, with the query string. */
  url: string;
  /** What the app sent: the parsed JSON, the text when it is not JSON, or undefined for an empty body. */
  body: unknown;
}) => Answer | undefined | Promise<Answer | undefined>;

/**
 * The origin the way the browser writes it. Without a scheme, "localhost:3000" is still a valid URL,
 * but its origin is the text "null", which would match nothing without a word.
 */
const parseOrigin = (text: string) => {
  const origin = URL.canParse(text) ? new URL(text).origin : "null";
  if (origin === "null") {
    throw new TypeError(
      `[mocks-to-msw] Invalid origin "${text}". Use the scheme, the domain and the port, such as "https://api.example.com".`
    );
  }
  return origin;
};

const parseBody = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text || undefined;
  }
};

/**
 * Creates one handler for every request to the given origins, with any method and path.
 * Unlike `mock.get()`, it needs no mock file: a function decides each response.
 * @param origins The origins to intercept, that is the scheme, the domain and the port of each.
 * @param answer A function that decides the response.
 * @example
 * ```ts
 * createAnswerHandler(['https://api.example.com'], ({ method, url }) => {
 *   const { pathname } = new URL(url);
 *   return method === 'GET' && pathname === '/client'
 *     ? { status: 200, json: { name: 'John' } }
 *     : { status: 501, json: { message: `No mock for ${method} ${pathname}` } };
 * });
 * ```
 */
export const createAnswerHandler = (origins: readonly string[], answer: AnswerRequest): MocksRequestReturn => {
  // Not "*": MSW would then take every request of the page for a handled one and never warn about it.
  const anyOrigin = origins.map((origin) => parseOrigin(origin).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

  return http.all(new RegExp(`^(?:${anyOrigin})/`), async ({ request }) => {
    const found = await answer({
      method: request.method,
      url: request.url,
      body: parseBody(await request.clone().text()),
    });
    return found && toResponse(found.json, found);
  });
};
