import { expect, jest, test } from "@jest/globals";
import * as sdk from "@react-native-firebase/auth";
import { TamaguiProvider } from "tamagui";
import config from "../../tamagui.config";
import { LoginForm } from "../components/LoginForm";
import { AppTextInput } from "../components/AppTextInput";
import { DetailFooterAction } from "../components/DetailFooterAction";
import { nativeFirebase } from "./nativeFirebase";
import { customFetch } from "../api/customFetch";
import { subscribeAuthSessionInvalidation } from "./authSessionEvents";

jest.mock("expo-constants", () => ({ expoConfig: { extra: { firebaseAuth: { local: true, apiUrl: "http://127.0.0.1:3987", projectId: "demo-fixture" } } } }));
jest.mock("../lib/tokenStorage", () => ({}));
jest.mock("@react-native-firebase/auth", () => {
    const user = { uid: "fixture", emailVerified: true };
    const auth = { app: { options: { projectId: "demo-fixture" } }, currentUser: user };
    return {
        getAuth: () => auth,
        connectAuthEmulator: jest.fn(),
        signInWithEmailAndPassword: jest.fn(async () => ({ user })),
        createUserWithEmailAndPassword: jest.fn(),
        sendPasswordResetEmail: jest.fn(),
        sendEmailVerification: jest.fn(),
        signOut: jest.fn(),
        onAuthStateChanged: (_auth: unknown, notify: (user: typeof auth.currentUser) => void) => { notify(auth.currentUser); return () => {}; },
        getIdToken: jest.fn(async (_user, refresh) => refresh ? "renewed" : "fixture"),
    };
});

test("sign-in does not use emulator, create accounts or send automatic mail", async () => {
    const client = nativeFirebase!;
    expect(client.local).toBe(true);
    const email = "fixture@example.invalid";
    expect(await client.submit("login", email, " test ")).toBe("");
    expect(sdk.signInWithEmailAndPassword).toHaveBeenCalledWith(sdk.getAuth(), email, " test ");
    expect(sdk.connectAuthEmulator).not.toHaveBeenCalled();
    jest.mocked(sdk.signInWithEmailAndPassword).mockResolvedValueOnce({
        user: { uid: "fixture", emailVerified: false },
    } as Awaited<ReturnType<typeof sdk.signInWithEmailAndPassword>>);
    expect(await client.submit("login", email, "test")).toEqual({ verificationUid: "fixture" });
    expect(sdk.signOut).not.toHaveBeenCalled();
    expect(sdk.createUserWithEmailAndPassword).not.toHaveBeenCalled();
    expect(sdk.sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(sdk.sendEmailVerification).not.toHaveBeenCalled();
});

test("unlinked profile rejection renews once, then invalidates without Auth0 fallback", async () => {
    const original = global.fetch;
    const calls: string[] = [];
    const invalidated = jest.fn();
    const unsubscribe = subscribeAuthSessionInvalidation(invalidated);
    global.fetch = async (url, options) => {
        expect(url).toBe("http://127.0.0.1:3987/v1/me");
        calls.push(new Headers(options?.headers).get("Authorization")!);
        return new Response("", { status: 401 });
    };
    try {
        await expect(customFetch("/v1/me", {})).rejects.toMatchObject({ status: 401 });
        expect(calls).toEqual(["Bearer fixture", "Bearer renewed"]);
        expect(invalidated).toHaveBeenCalledTimes(1);
    } finally {
        global.fetch = original;
        unsubscribe();
    }
});

test("registered form submits just the native sign-in and clears the masked password", async () => {
    const { create, act } = require("react-test-renderer");
    let screen: ReturnType<typeof create>;
    await act(async () => { screen = create(<TamaguiProvider config={config} defaultTheme="light"><LoginForm /></TamaguiProvider>); });
    const inputs = () => screen.root.findAllByType(AppTextInput);
    const actions = () => screen.root.findAllByType(DetailFooterAction);
    expect(actions()).toHaveLength(1);
    expect(actions()[0].props.label).toBe("Sign In");
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/Create Account/);
    expect(JSON.stringify(screen.toJSON())).toMatch(/Forgot password/);
    expect(inputs()[1].props.secureTextEntry).toBe(true);
    // iOS pairs these two to offer saved logins above the keyboard.
    expect(inputs().map((n: any) => n.props.textContentType)).toEqual(["username", "password"]);
    await act(async () => {
        inputs()[0].props.onChangeText("  form@example.invalid  ");
        inputs()[1].props.onChangeText(" spaces ");
    });
    await act(async () => { await actions()[0].props.onPress(); });
    expect(sdk.signInWithEmailAndPassword).toHaveBeenLastCalledWith(sdk.getAuth(), "form@example.invalid", " spaces ");
    expect(inputs()[1].props.value).toBe("");
    await act(async () => { screen.unmount(); });
});

test.each(["cancel", "send", "failure", "changed user"])("unverified account: %s", async scenario => {
    const { create, act } = require("react-test-renderer");
    const client = nativeFirebase!;
    const user = sdk.getAuth().currentUser!;
    const notify = jest.fn();
    const send = jest.mocked(sdk.sendEmailVerification);
    send.mockClear();
    jest.mocked(sdk.signOut).mockClear();
    Object.assign(user, { emailVerified: false });
    let screen: ReturnType<typeof create>;
    try {
        await act(async () => { screen = create(<TamaguiProvider config={config} defaultTheme="light"><LoginForm /></TamaguiProvider>); });
        const inputs = () => screen.root.findAllByType(AppTextInput);
        const buttons = () => screen.root.findAllByType(DetailFooterAction);
        await act(async () => {
            inputs()[0].props.onChangeText("test@example.invalid");
            inputs()[1].props.onChangeText("fixture-only");
        });
        await act(async () => { await buttons()[0].props.onPress(); });
        expect(inputs()).toHaveLength(0);
        expect(buttons()[0].props.label).toBe("Send verification email");
        expect(buttons()[1].props.label).toBe("Back to sign in");
        expect(send).not.toHaveBeenCalled();
        client.observe(notify)();
        expect(notify).toHaveBeenCalledWith(false);
        expect(await client.token()).toBeNull();
        if (scenario === "failure") send.mockRejectedValueOnce({ code: "auth/too-many-requests" });
        if (scenario === "changed user") Object.assign(user, { uid: "different" });
        const press = buttons()[scenario === "cancel" ? 1 : 0].props.onPress;
        await act(async () => { await Promise.all([press(), press()]); });
        expect(inputs()[1].props.value).toBe("");
        expect(send).toHaveBeenCalledTimes(scenario === "send" || scenario === "failure" ? 1 : 0);
        if (scenario === "send") expect(send).toHaveBeenCalledWith(user);
        expect(sdk.signOut).toHaveBeenCalledTimes(scenario === "changed user" ? 0 : 1);
        const text = JSON.stringify(screen.toJSON());
        if (scenario === "send") expect(text).toMatch(/Check your inbox/);
        else expect(text).not.toMatch(/Check your inbox/);
        if (scenario === "failure") expect(text).toMatch(/Too many attempts/);
    } finally {
        Object.assign(user, { uid: "fixture", emailVerified: true });
        await act(async () => { screen?.unmount(); });
    }
});

test('reset passes only the address and does not disclose whether it exists', async () => {
    const email = 'recovery@example.invalid';
    const send = jest.mocked(sdk.sendPasswordResetEmail);
    const result = await nativeFirebase!.submit('reset', email, '');
    expect(send).toHaveBeenCalledWith(sdk.getAuth(), email);
    send.mockRejectedValueOnce({ code: 'auth/user-not-found' });
    expect(await nativeFirebase!.submit('reset', email, '')).toBe(result);
});

test('a successful renewal retries the same API request without Auth0 storage', async () => {
    const original = global.fetch;
    const calls: string[] = [];
    global.fetch = async (url, options) => {
        expect(url).toBe('http://127.0.0.1:3987/v1/me');
        calls.push(new Headers(options?.headers).get('Authorization')!);
        return new Response('', { status: calls.length === 1 ? 401 : 200 });
    };
    try {
        await nativeFirebase!.submit('login', 'repeat@example.invalid', 'fixture');
        await customFetch('/v1/me', {});
        expect(calls).toEqual(['Bearer fixture', 'Bearer renewed']);
        await expect(customFetch('https://other.invalid/v1/me', {})).rejects.toThrow(/relative API/);
    } finally {
        global.fetch = original;
    }
});

test('the form rejects blank input and only requests recovery after an explicit submit', async () => {
    const { create, act } = require('react-test-renderer');
    jest.mocked(sdk.sendPasswordResetEmail).mockClear();
    jest.mocked(sdk.signInWithEmailAndPassword).mockClear();
    let screen: ReturnType<typeof create>;
    await act(async () => { screen = create(<TamaguiProvider config={config} defaultTheme="light"><LoginForm /></TamaguiProvider>); });
    const actions = () => screen.root.findAllByType(DetailFooterAction);
    await act(async () => { await actions()[0].props.onPress(); });
    expect(JSON.stringify(screen.toJSON())).toMatch(/Enter a valid email address/);
    expect(sdk.signInWithEmailAndPassword).not.toHaveBeenCalled();
    const forgot = screen.root.findAll((n: any) => n.props.children === 'Forgot password?' && n.props.onPress)[0];
    await act(async () => { forgot.props.onPress(); });
    expect(actions()[0].props.label).toBe('Send Reset Link');
    expect(screen.root.findAllByType(AppTextInput)).toHaveLength(1);
    expect(screen.root.findByType(AppTextInput).props.textContentType).toBe('emailAddress');
    expect(sdk.sendPasswordResetEmail).not.toHaveBeenCalled();
    await act(async () => { screen.root.findByType(AppTextInput).props.onChangeText('reset@example.invalid'); });
    await act(async () => { await actions()[0].props.onPress(); });
    expect(sdk.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(actions()[0].props.label).toBe('Sign In');
    await act(async () => { screen.unmount(); });
});
