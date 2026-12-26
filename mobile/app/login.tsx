import { useEffect, useRef, useState } from "react";
import {
    AccessibilityInfo,
    Animated,
    Easing,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
} from "react-native";
import { nativeFirebase } from "../src/auth/nativeFirebase";
import { HostedLogin } from "../src/components/HostedLogin";
import { LoginForm } from "../src/components/LoginForm";
import * as WebBrowser from "expo-web-browser";
import { useLocalSearchParams } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { devAccessTokenFor } from "../src/auth/devStack";
import { DEV_STACK_API_URL } from "../src/auth/devStackEnv";
import { useAuth } from "../src/context/AuthContext";
import { View, Text, YStack } from "tamagui";
import { PageContainer } from "../src/components/PageContainer";
import { SafeAreaView } from "react-native-safe-area-context";
import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from "../src/lib/legalLinks";

if (!nativeFirebase) WebBrowser.maybeCompleteAuthSession();

// ---------------------------------------------------------------------------
// Staggered entrance animation hook
// ---------------------------------------------------------------------------

function useReducedMotionPreference() {
    const [reducedMotion, setReducedMotion] = useState(false);

    useEffect(() => {
        let mounted = true;

        AccessibilityInfo.isReduceMotionEnabled?.()
            .then((enabled) => {
                if (mounted) {
                    setReducedMotion(Boolean(enabled));
                }
            })
            .catch(() => {
                // Ignore unsupported platforms / implementations.
            });

        const subscription = AccessibilityInfo.addEventListener?.(
            "reduceMotionChanged",
            (enabled) => {
                setReducedMotion(Boolean(enabled));
            }
        );

        return () => {
            mounted = false;
            subscription?.remove?.();
        };
    }, []);

    return reducedMotion;
}

function useStaggeredEntrance(count: number, baseDelay = 80) {
    const reducedMotion = useReducedMotionPreference();
    const anims = useRef(
        Array.from({ length: count }, () => new Animated.Value(0))
    ).current;

    useEffect(() => {
        if (reducedMotion) {
            anims.forEach((a) => a.setValue(1));
            return;
        }

        const sequence = anims.map((anim, i) =>
            Animated.timing(anim, {
                toValue: 1,
                duration: 350,
                delay: i * baseDelay,
                easing: Easing.out(Easing.cubic),
                useNativeDriver: Platform.OS !== "web",
            })
        );

        Animated.stagger(baseDelay, sequence).start();
    }, [anims, baseDelay, reducedMotion]);

    return anims.map((anim) => ({
        opacity: anim,
        transform: [
            {
                translateY: anim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [18, 0],
                }),
            },
        ],
    }));
}

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

/** On the simulator test stack, signs in from `yellowbook://login?devUser=<name>`; see src/auth/devStack. */
function useDevSignInLink() {
    const { signIn } = useAuth();
    const queryClient = useQueryClient();
    const { devUser } = useLocalSearchParams<{ devUser?: string }>();

    useEffect(() => {
        const accessToken = DEV_STACK_API_URL ? devAccessTokenFor(devUser) : null;
        if (!accessToken) return;
        // Switching dev users must not show the previous user's cached data.
        queryClient.clear();
        void signIn({ accessToken });
    }, [devUser, queryClient, signIn]);
}

export default function LoginScreen() {
    useDevSignInLink();
    const { profileAccessDenied } = useAuth();
    const entrance = useStaggeredEntrance(5);

    return (
        <SafeAreaView style={{ flex: 1, backgroundColor: "#FBF8F3" }}>
            <KeyboardAvoidingView
                style={{ flex: 1 }}
                behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
                <ScrollView
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ flexGrow: 1 }}
                >
                    <PageContainer
                        flex={undefined}
                        flexGrow={1}
                        backgroundColor="$background"
                        justifyContent="center"
                        alignItems="center"
                        paddingHorizontal="$6"
                        paddingVertical="$5"
                    >
                        {/* Logo mark — embossed Moleskine feel with shadow */}
                        <Animated.View style={entrance[0]}>
                            <View
                                width={60}
                                height={60}
                                borderRadius="$8"
                                backgroundColor="$accentBackground"
                                justifyContent="center"
                                alignItems="center"
                                marginBottom="$2"
                                // @ts-ignore – RN shadow props
                                shadowColor="#B8860B"
                                shadowOffset={{ width: 0, height: 6 }}
                                shadowOpacity={0.18}
                                shadowRadius={16}
                                style={{ elevation: 8 }}
                            >
                                <Text
                                    fontFamily="$heading"
                                    fontSize="$11"
                                    color="$accentColor"
                                    accessibilityLabel="YellowBook logo"
                                >
                                    Y
                                </Text>
                            </View>
                        </Animated.View>

                        {/* Headline */}
                        <Animated.View style={entrance[1]}>
                            <Text
                                fontFamily="$heading"
                                fontSize="$11"
                                color="$color"
                                textAlign="center"
                                marginBottom="$1"
                            >
                                YellowBook
                            </Text>
                        </Animated.View>

                        {/* Tagline */}
                        <Animated.View style={entrance[2]}>
                            <YStack alignItems="center" marginBottom="$5">
                                {/* Decorative golden divider */}
                                <View
                                    width={40}
                                    height={2}
                                    borderRadius="$12"
                                    backgroundColor="$accentBackground"
                                    opacity={0.5}
                                    marginBottom="$2"
                                />
                                <Text
                                    fontFamily="$body"
                                    fontSize="$5"
                                    color="$colorSecondary"
                                    textAlign="center"
                                    lineHeight="$5"
                                    paddingHorizontal="$2"
                                >
                                    A calm place to nurture the{"\n"}relationships that
                                    matter most.
                                </Text>
                            </YStack>
                        </Animated.View>

                        {/* Action area */}
                        <Animated.View
                            style={[entrance[3], { width: "100%", maxWidth: 360 }]}
                        >
                            {nativeFirebase ? <LoginForm accessDenied={profileAccessDenied} /> : <HostedLogin />}
                        </Animated.View>

                        {/* Footer */}
                        <Animated.View style={[entrance[4], { marginTop: 16 }]}>
                            <Text
                                fontFamily="$body"
                                fontSize="$2"
                                color="$colorTertiary"
                                textAlign="center"
                                lineHeight="$3"
                            >
                                By continuing, you agree to our{"\n"}
                                <Text
                                    fontFamily="$body"
                                    fontSize="$2"
                                    color="$colorSecondary"
                                    textDecorationLine="underline"
                                    accessibilityRole="link"
                                    onPress={() => void WebBrowser.openBrowserAsync(TERMS_OF_SERVICE_URL)}
                                >
                                    Terms of Service
                                </Text>{" "}
                                and{" "}
                                <Text
                                    fontFamily="$body"
                                    fontSize="$2"
                                    color="$colorSecondary"
                                    textDecorationLine="underline"
                                    accessibilityRole="link"
                                    onPress={() => void WebBrowser.openBrowserAsync(PRIVACY_POLICY_URL)}
                                >
                                    Privacy Policy
                                </Text>
                                .
                            </Text>
                        </Animated.View>
                    </PageContainer>
                </ScrollView>
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}
