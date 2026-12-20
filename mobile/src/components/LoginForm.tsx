import { useRef, useState } from "react";
import { Keyboard, type TextInput } from "react-native";
import { makeRedirectUri, useAuthRequest } from "expo-auth-session";
import { Text, useTheme, XStack, YStack } from "tamagui";

import {
    createAccount,
    exchangeCode,
    LoginError,
    scopes,
    sendPasswordReset,
    signInWithPassword,
} from "../auth/auth0";
import { useAuth } from "../context/AuthContext";
import { AppTextInput } from "./AppTextInput";
import { DetailFooterAction } from "./DetailFooterAction";

const discovery = {
    authorizationEndpoint: `https://${process.env.EXPO_PUBLIC_AUTH0_DOMAIN}/authorize`,
};
const redirectUri = makeRedirectUri({ scheme: "yellowbook", path: "login" });
const labels = {
    login: ["Sign In", "Signing in…"],
    signup: ["Create Account", "Creating account…"],
    reset: ["Send Reset Link", "Sending link…"],
};
type Mode = keyof typeof labels;
type Provider = "google" | "browser";

export function LoginForm() {
    const { signIn } = useAuth();
    const theme = useTheme();
    const passwordInput = useRef<TextInput>(null);
    const [mode, setMode] = useState<Mode>("login");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<LoginError | null>(null);
    const [notice, setNotice] = useState("");
    const [focused, setFocused] = useState<"email" | "password" | null>(null);
    const [request, , promptAsync] = useAuthRequest({
        clientId: process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID!,
        scopes,
        redirectUri,
        extraParams: { audience: process.env.EXPO_PUBLIC_AUTH0_AUDIENCE! },
    }, discovery);

    function changeMode(next: Mode) {
        setMode(next);
        setError(null);
        setNotice("");
        setPassword("");
    }

    // Only an explicit provider/verification button can open a browser session.
    async function signInWithProvider(provider: Provider) {
        if (!request?.url || !request.codeVerifier) return;
        const url = new URL(request.url);
        if (provider === "google") url.searchParams.set("connection", "google-oauth2");
        const result = await promptAsync({ url: url.toString(), preferEphemeralSession: true });
        if (result.type === "cancel" || result.type === "dismiss") return;
        if (result.type !== "success" || !result.params.code) {
            throw new LoginError("We couldn't sign you in. Please try again.");
        }
        await signIn(await exchangeCode(result.params.code, request.codeVerifier, redirectUri));
    }

    async function submit(provider?: Provider) {
        if (busy) return;
        Keyboard.dismiss();
        setError(null);
        setNotice("");
        setBusy(true);
        try {
            if (provider) {
                setPassword("");
                await signInWithProvider(provider);
                return;
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
                throw new LoginError("Enter a valid email address.");
            }
            if (mode === "reset") {
                await sendPasswordReset(email);
                changeMode("login");
                setNotice("If there's an account for that email, we'll send a password reset link.");
                return;
            }
            if (!password) throw new LoginError("Enter your password.");
            if (mode === "signup") {
                await createAccount(email, password);
                // A failed token request must not cause a second signup on retry.
                changeMode("login");
                setNotice("Account created. Check your email for a verification link.");
            }
            const session = await signInWithPassword(email, password);
            setPassword("");
            await signIn(session);
        } catch (err) {
            setError(err instanceof LoginError ? err : new LoginError("Something went wrong. Please try again."));
        } finally {
            setBusy(false);
        }
    }

    const inputStyle = (field: typeof focused) => ({
        backgroundColor: theme.surface?.val,
        borderColor: focused === field ? theme.borderColorFocus?.val : theme.borderColor?.val,
        borderWidth: focused === field ? 2 : 1,
        borderRadius: 12,
        color: theme.color?.val,
        fontSize: 16,
        paddingHorizontal: 16,
        minHeight: 48,
    });
    const actionLabel = labels[mode][busy ? 1 : 0];
    const toggleLabel = mode === "login" ? "Create Account" : "Back to Sign In";

    return (
        <YStack gap="$3">
            <YStack gap="$1">
                <Text fontFamily="$body" fontSize="$4" color="$colorSecondary">Email</Text>
                <AppTextInput
                    accessibilityLabel="Email"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    keyboardType="email-address"
                    editable={!busy}
                    value={email}
                    onChangeText={setEmail}
                    onFocus={() => setFocused("email")}
                    onBlur={() => setFocused(null)}
                    returnKeyType={mode === "reset" ? "send" : "next"}
                    onSubmitEditing={() => mode === "reset" ? submit() : passwordInput.current?.focus()}
                    style={inputStyle("email")}
                />
            </YStack>
            {mode !== "reset" && (
                <YStack gap="$1">
                    <XStack alignItems="center" justifyContent="space-between">
                        <Text fontFamily="$body" fontSize="$4" color="$colorSecondary">Password</Text>
                        {mode === "login" && (
                            <Text
                                accessibilityRole="button"
                                fontFamily="$body"
                                fontSize="$3"
                                color="$colorSecondary"
                                textDecorationLine="underline"
                                onPress={busy ? undefined : () => changeMode("reset")}
                                cursor="pointer"
                            >
                                Forgot password?
                            </Text>
                        )}
                    </XStack>
                    <AppTextInput
                        ref={passwordInput}
                        accessibilityLabel="Password"
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete={mode === "signup" ? "new-password" : "current-password"}
                        editable={!busy}
                        value={password}
                        onChangeText={setPassword}
                        onFocus={() => setFocused("password")}
                        onBlur={() => setFocused(null)}
                        returnKeyType="go"
                        onSubmitEditing={() => submit()}
                        style={inputStyle("password")}
                    />
                </YStack>
            )}
            {!!notice && (
                <Text accessibilityLiveRegion="polite" fontFamily="$body" fontSize="$4" color="$colorSecondary">
                    {notice}
                </Text>
            )}
            {error && (
                <Text accessibilityRole="alert" fontFamily="$body" fontSize="$4" color="$destructiveColor">
                    {error.message}
                </Text>
            )}
            {error?.needsBrowser && (
                <DetailFooterAction
                    label="Continue in Browser"
                    accessibilityLabel="Continue in Browser"
                    onPress={() => submit("browser")}
                    disabled={busy || !request}
                />
            )}
            <DetailFooterAction
                label={actionLabel}
                accessibilityLabel={actionLabel}
                onPress={() => submit()}
                disabled={busy}
                tone="accent"
                variant="filled"
                labelSize="$5"
            />
            {mode !== "reset" && (
                <DetailFooterAction
                    label="Continue with Google"
                    accessibilityLabel="Continue with Google"
                    onPress={() => submit("google")}
                    disabled={busy || !request}
                    labelSize="$5"
                />
            )}
            <DetailFooterAction
                label={toggleLabel}
                accessibilityLabel={toggleLabel}
                onPress={() => changeMode(mode === "login" ? "signup" : "login")}
                disabled={busy}
                variant="ghost"
            />
        </YStack>
    );
}
