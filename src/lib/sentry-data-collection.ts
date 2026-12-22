/**
 * What Sentry may collect. Sentry 11 collects bodies, database parameters, AI
 * inputs and user details unless told not to, and this app holds health data.
 */
const IDENTIFYING = { deny: ["forwarded", "-ip", "remote-", "via", "-user"] };

export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: IDENTIFYING, response: IDENTIFYING },
  httpBodies: [],
  urlQueryParams: IDENTIFYING,
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: true, variables: false },
};
