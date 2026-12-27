# Bundled: @simplewebauthn/server 14.2.1 (MIT)

[SimpleWebAuthn](https://github.com/MasterKale/SimpleWebAuthn) checks what a security key signs. It is bundled and pinned here so the function downloads nothing when it starts or is deployed. The licenses of everything inside are in [LICENSES.txt](LICENSES.txt).

To build it again (the same version gives the same file), in an empty folder:

```sh
npm init -y && npm i @simplewebauthn/server@14.2.1 esbuild
echo 'export { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from "@simplewebauthn/server";' > entry.js
npx esbuild entry.js --bundle --format=esm --platform=neutral --main-fields=module,main --conditions=import,module --minify --legal-comments=none --outfile=simplewebauthn-server-14.2.1.js
```
