import { useState } from "react";
import { exchangeCodeAsync, makeRedirectUri, useAuthRequest } from "expo-auth-session";
import { Text, YStack } from "tamagui";
import { getProfileNameSuggestion, scopes } from "../auth/auth0";
import { useAuth } from "../context/AuthContext";
import { DetailFooterAction } from "./DetailFooterAction";

const discovery = {
    authorizationEndpoint: `https://${process.env.EXPO_PUBLIC_AUTH0_DOMAIN}/authorize`,
    tokenEndpoint: `https://${process.env.EXPO_PUBLIC_AUTH0_DOMAIN}/oauth/token`,
};
const clientId = process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID!;
const redirectUri = makeRedirectUri({ scheme: "yellowbook", path: "login" });

// Keep Universal Login + PKCE for ordinary builds and web. No Password grant.
export function HostedLogin() {
    const { signIn } = useAuth();
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const [request, , promptAsync] = useAuthRequest({
        clientId, redirectUri, scopes,
        extraParams: { audience: process.env.EXPO_PUBLIC_AUTH0_AUDIENCE! },
    }, discovery);

    async function submit(signup: boolean) {
        if (busy || !request?.url || !request.codeVerifier) return;
        setBusy(true);
        setFailed(false);
        try {
            const url = new URL(request.url);
            if (signup) url.searchParams.set("screen_hint", "signup");
            const result = await promptAsync({ url: url.toString(), preferEphemeralSession: true });
            if (result.type === "cancel" || result.type === "dismiss") return;
            if (result.type !== "success" || !result.params.code) return setFailed(true);
            const session = await exchangeCodeAsync({
                clientId, redirectUri, code: result.params.code,
                extraParams: { code_verifier: request.codeVerifier },
            }, discovery);
            await signIn({
                accessToken: session.accessToken,
                refreshToken: session.refreshToken,
                profileNameSuggestion: getProfileNameSuggestion(session.idToken),
            });
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <YStack gap="$3">
            {failed && <Text accessibilityRole="alert" color="$destructiveColor">Couldn't sign in. Try again.</Text>}
            <DetailFooterAction label="Sign In" accessibilityLabel="Sign In" onPress={() => submit(false)}
                disabled={busy || !request} tone="accent" variant="filled" labelSize="$5" />
            <DetailFooterAction label="Create Account" accessibilityLabel="Create Account"
                onPress={() => submit(true)} disabled={busy || !request} labelSize="$5" />
        </YStack>
    );
}
