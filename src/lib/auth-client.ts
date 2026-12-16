import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";

// The OAuth client plugin sends the signed query of an app's sign-in request (such as Claude's)
// along with sign-in, sign-up and consent, so Better Auth can continue that request.
export const authClient = createAuthClient({ plugins: [oauthProviderClient()] });
