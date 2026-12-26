# pi-to-go security

How access to pi-to-go is protected. Local network only. Nothing is published to
the internet, and no third party is involved in the connection.

## Threat model

Everyone on the network is untrusted. That includes guests, phones, laptops, and
smart devices. The hub itself has no authentication of any kind today: any device
that can reach the port can drive the harness.

The goal is that only devices holding a certificate issued for them can reach the
hub, and that the connection is encrypted.

## Decisions

- **Mutual TLS.** The server proves itself to the client, and the client proves
  itself to the server, with certificates from one private authority.
- **One private authority**, created once, whose private key lives on the laptop
  and never on an always-on machine.
- **Caddy on the Proxmox host** terminates TLS and requires a client certificate.
  It is the only way in.
- **Numeric address, no DNS.** Clients dial the Proxmox host's numeric LAN
  address. The server certificate carries an `iPAddress` subject alternative
  name for that address. There is no local domain name, no CoreDNS, and no
  client DNS configuration.
- **The hub keeps speaking plain HTTP**, reachable only from Caddy's address.
- **No access tokens.** Certificates are the authentication. The enrollment
  token only authorizes one certificate request.
- **No revocation machinery.** A device that should lose access is re-enrolled
  after its certificate is discarded. Client certificates expire after 180 days.
  A shared authority is acceptable because devices are few.
- **No internet exposure.** No public domain, no public certificate, no tunnel
  service.

## Certificate lifetimes

- Root authority: ten years. Renewing a device must never require rebuilding the
  authority.
- Server certificate: three years.
- Client certificates: 180 days, reissued through enrollment.

## Components

```text
laptop
  private authority key        never leaves this machine
  enrollment ceremony           signs one request, then exits
  hub                          plain HTTP, Caddy's address only

proxmox host
  Caddy                        TLS termination with IP SAN, client certificate
                               required, reverse proxy to the laptop's hub

phone
  Android app                  enrollment screen, then the page

laptop browsers
  identity in the macOS keychain, same rule as the phone
```

## Enrollment

1. On the laptop, run the enrollment command. It prints a QR code containing a
   local HTTPS numeric address and a high-entropy single-use token, then waits
   for one request with a short timeout.
2. In the app, scan the code. The app verifies the listener's certificate against
   the authority certificate shipped in the app, generates a key inside the
   Android keystore, builds a certificate request, and posts it over HTTPS with
   the token.
3. The command signs the request, returns the certificate, prints the result, and
   exits. The token is spent and the listener is gone.

The private key never leaves the device. The request and certificate are public
values; the enrollment token travels only inside the HTTPS connection.

## The Android application

The application exists for security only. It is not a product surface.

- Screen one, when no valid certificate is present: enrollment.
- Screen two, otherwise: a single WebView pointed at one URL.
- It trusts only the private authority, and refuses cleartext. The authority
  certificate ships in the app, so enrollment and the hub use the same trust.
- Android Network Security Configuration enforces that trust: the base
  configuration permits no cleartext and lists only the bundled authority as a
  trust anchor, with no system or user CAs. No domain rule uses a numeric
  address; Android rejects IP literals in domain rules.
- The server certificate carries an `iPAddress` subject alternative name for the
  hub address. Android matches a numeric URL against that SAN and does not fall
  back to the common name or a DNS SAN.
- The WebView supplies the client certificate from `AndroidKeyStore` in
  `onReceivedClientCertRequest`. The app checks that the requested issuers
  include the private authority, loads the key and chain, and calls `proceed`;
  with no valid certificate it calls `cancel`.
- `onReceivedSslError` always cancels. The app never proceeds past a
  certificate error.
- WebView caches a client-certificate choice in memory per host and port. The
  app clears that cache with `clearClientCertPreferences` on enrollment,
  re-enrollment, certificate expiry, and certificate replacement.
- Navigation is restricted to that host. No JavaScript bridge, no injected
  scripts, no file access. Internet and camera permissions only, and no other
  permissions.
- Enrollment and the hub both use the same bundled authority certificate
  through the app's network security configuration.
- The app verifies on the target device that a hardware-backed Android
  Keystore key can generate and sign a request and complete a WebView
  client-certificate handshake.
- Every interface change, every fix, every feature arrives from the extension
  through the page. The application is rebuilt only if the authority or the URL
  changes.

## Firewall

- On the laptop: accept the hub's port only from Caddy's address. This closes the
  bypass where the laptop itself could reach the hub directly.
- On the Proxmox host: accept 443 only from the local network. Optional hardening,
  since nothing is forwarded from the router.

## Verification

Every check is a negative test first.

- A client with no certificate is refused during the handshake.
- A client with a certificate from a different authority is refused.
- An enrollment request with no token, a spent token, or over plain HTTP is
  refused.
- A request to the hub over plain HTTP, from any address other than Caddy, is
  refused.
- The application with an expired certificate shows enrollment, not the page.
- The application refuses to navigate to any other host.
- The page behaves exactly as it does today once a certificate is accepted.

## Rejected, with the reason

- **A custom local domain name.** A name needs CoreDNS or another resolver plus
  per-device or network-wide DNS changes, and Android has no per-domain resolver
  setting. Those hurdles are not worth carrying for one service. Clients use the
  Proxmox host's numeric address instead.
- **A bearer token.** Weaker than a certificate, and it has to be pasted or
  stored somewhere.
- **WireGuard between phone and laptop.** Would work, but needs a second
  application and a second toggle for the same encryption.
- **A public certificate.** Requires internet exposure, which was ruled out.
- **A private authority in a mobile browser.** DuckDuckGo renders with the system
  WebView component, which ignores user-installed authorities. Only Chrome reads
  them, and depending on a specific browser is not acceptable.
- **Revocation lists.** Not worth the machinery for a handful of devices.
- **Notifications.** Wanted eventually, deliberately out of scope now. They would
  require a foreground service and a permanent notification.

## Residual risks accepted

- Anyone who can use the laptop while it is unlocked can use the identity stored
  in its keychain.
- On Android the key is held in the hardware keystore and cannot be extracted, so
  the equivalent risk is a compromised, unlocked phone.
- The authority private key on the laptop is the single most valuable object in
  this design. If it is lost, every device and the server must be re-enrolled. If
  it is stolen, an attacker can mint identities until it is replaced.

## Open

- The hub's bind address and port, decided when the laptop's network setup is
  reviewed.
