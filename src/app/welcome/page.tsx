import { WelcomeContent, welcomeMetadata } from "./welcome-content";

export const generateMetadata = welcomeMetadata;

export default function WelcomePage() {
  return <WelcomeContent lang="en" />;
}
