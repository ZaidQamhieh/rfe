import Constants from 'expo-constants';

/** The GitHub repository (owner/name) that publishes this app's releases. Set `expo.extra.githubRepo` in app.json to change it. */
export const GITHUB_REPO: string = (Constants.expoConfig?.extra?.githubRepo as string | undefined) ?? 'ZaidQamhieh/rfe';
