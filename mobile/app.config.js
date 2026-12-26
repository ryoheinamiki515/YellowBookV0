// Existing Auth0 builds are the rollback. Never send Firebase JS to an old native runtime.
module.exports = ({ config }) => {
    const local = process.env.YB_FIREBASE_LOCAL === '1';
    const release = process.env.YB_FIREBASE_NATIVE === '1';
    if (!local && !release) return config;
    if (local && (release || process.env.EAS_BUILD || process.env.NODE_ENV === 'production')) {
        throw new Error('Local Firebase is for simulator development only');
    }
    const projectId = process.env.YB_FIREBASE_PROJECT_ID;
    if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
        throw new Error('Set YB_FIREBASE_PROJECT_ID for this native build');
    }
    const apiUrl = local ? 'http://127.0.0.1:3987' : process.env.EXPO_PUBLIC_API_BASE_URL;
    if (release && (!apiUrl || new URL(apiUrl).protocol !== 'https:' || new URL(apiUrl).origin !== apiUrl)) {
        throw new Error('Set an HTTPS API origin for Firebase releases');
    }
    return {
        ...config,
        extra: { ...config.extra, firebaseAuth: { projectId, apiUrl, local } },
        runtimeVersion: `firebase-${config.version}`,
        updates: { enabled: false },
        ios: {
            ...config.ios,
            googleServicesFile: process.env.GOOGLE_SERVICES_PLIST || './.firebase-local/GoogleService-Info.plist',
        },
        android: {
            ...config.android,
            googleServicesFile: process.env.GOOGLE_SERVICES_JSON || './.firebase-local/google-services.json',
        },
        plugins: [
            ...config.plugins,
            '@react-native-firebase/app',
            '@react-native-firebase/auth',
            ['expo-build-properties', {
                ios: { useFrameworks: 'static', forceStaticLinking: ['RNFBApp', 'RNFBAuth'], networkInspector: false },
                android: { networkInspector: false },
            }],
        ],
    };
};
