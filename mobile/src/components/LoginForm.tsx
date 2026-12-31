import { useRef, useState } from "react";
import { Keyboard, type TextInput } from "react-native";
import { Text, useTheme, XStack, YStack } from "tamagui";

import { nativeFirebase } from "../auth/nativeFirebase";
import { firebaseError } from "../auth/firebaseError";
import { AppTextInput } from "./AppTextInput";
import { DetailFooterAction } from "./DetailFooterAction";

const labels = {
    login: ["Sign In", "Signing in…"],
    reset: ["Send Reset Link", "Sending link…"],
};
type Mode = keyof typeof labels;

export function LoginForm({ accessDenied = false }: { accessDenied?: boolean }) {
    const theme = useTheme();
    const passwordInput = useRef<TextInput>(null);
    const [mode, setMode] = useState<Mode>("login");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [verificationUid, setVerificationUid] = useState<string | null>(null);
    const finishing = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState(accessDenied
        ? "We couldn’t open your profile. Check that this account is linked, then sign in again."
        : "");
    const [focused, setFocused] = useState<"email" | "password" | null>(null);

    function changeMode(next: Mode) {
        setMode(next);
        setError(null);
        setNotice("");
        setPassword("");
    }

    async function submit() {
        if (busy || !nativeFirebase) return;
        Keyboard.dismiss();
        setNotice("");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            setError("Enter a valid email address.");
            return;
        }
        if (mode !== "reset" && !password) {
            setError("Enter your password.");
            return;
        }
        setError(null);
        setBusy(true);
        try {
            const result = await nativeFirebase.submit(mode, email.trim(), password);
            changeMode("login");
            if (typeof result === "string") setNotice(result);
            else setVerificationUid(result.verificationUid);
        } catch (err) {
            setError(firebaseError(err));
        } finally {
            setPassword("");
            setBusy(false);
        }
    }

    async function finishVerification(send: boolean) {
        if (!nativeFirebase || !verificationUid || finishing.current) return;
        finishing.current = true;
        setBusy(true);
        try {
            await nativeFirebase.finishVerification(verificationUid, send);
            if (send) setNotice("Check your inbox, open the verification link, then sign in again.");
        } catch (err) {
            setError(firebaseError(err));
        } finally {
            setVerificationUid(null);
            setBusy(false);
            finishing.current = false;
        }
    }

    if (verificationUid) {
        return (
            <YStack gap="$3">
                <Text fontFamily="$heading" fontSize="$7" color="$color">Verify your email</Text>
                <Text fontFamily="$body" color="$colorSecondary">
                    Verify {email.trim()} before signing in. No email has been sent yet.
                </Text>
                <DetailFooterAction
                    label="Send verification email"
                    accessibilityLabel="Send verification email"
                    onPress={() => finishVerification(true)}
                    disabled={busy}
                    tone="accent"
                    variant="filled"
                />
                <DetailFooterAction
                    label="Back to sign in"
                    accessibilityLabel="Back to sign in"
                    onPress={() => finishVerification(false)}
                    disabled={busy}
                    variant="ghost"
                />
            </YStack>
        );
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
    const toggleLabel = "Back to Sign In";

    return (
        <YStack gap="$3">
            <Text fontFamily="$body" textAlign="center" fontSize="$3" color="$colorSecondary">
                {mode === "reset" ? "Enter your email to request a password reset link."
                    : "Sign in to your existing YellowBook account."}
            </Text>
            <YStack gap="$1">
                <Text fontFamily="$body" fontSize="$4" color="$colorSecondary">Email</Text>
                <AppTextInput
                    accessibilityLabel="Email"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    // iOS offers saved logins for "username"; "emailAddress" only offers contact info.
                    textContentType={mode === "reset" ? "emailAddress" : "username"}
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
                        autoComplete="current-password"
                        textContentType="password"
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
                    {error}
                </Text>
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
            {mode === "reset" && (
                <DetailFooterAction
                    label={toggleLabel}
                    accessibilityLabel={toggleLabel}
                    onPress={() => changeMode("login")}
                    disabled={busy}
                    variant="ghost"
                />
            )}
        </YStack>
    );
}
