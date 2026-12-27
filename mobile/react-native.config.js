// Keep Firebase out of Auth0 and simulator DEV_AUTH builds.
const enabled = process.env.YB_FIREBASE_LOCAL === '1' || process.env.YB_FIREBASE_NATIVE === '1';
const disabled = { platforms: { ios: null, android: null } };
module.exports = {
    dependencies: enabled ? {} : {
        '@react-native-firebase/app': disabled,
        '@react-native-firebase/auth': disabled,
    },
};
