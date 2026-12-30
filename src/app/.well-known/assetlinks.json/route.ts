// Nothing but this line: GitHub's code scanning doesn't read this folder, and
// tests/code-scan-files.test.ts fails on any other code here.
export { handleAssetLinks as GET } from "@/lib/android/asset-links-handler";
