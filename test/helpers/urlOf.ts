/** The URL a fetch stub was asked for, whatever form the caller passed it in. */
export function urlOf(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : String(input);
}
