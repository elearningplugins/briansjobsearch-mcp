/** Whether a host is the domain itself or one of its subdomains; a bare suffix test also accepts look-alikes such as "notgreenhouse.io". */
export function onDomain(host: string, domain: string): boolean {
  const name = host.toLowerCase();
  return name === domain || name.endsWith(`.${domain}`);
}
