export const windowsConsumerRecipe = {
  appId: '{8C5C39E5-F548-4A4A-86E6-F0C65B0A3D11}',
  appName: 'Rume',
  version: '0.4.0',
  userData: '%USERPROFILE%\\.habiff-rume',
  uninstallDeletes: ['{app}'],
  preservesUserData: true,
  rollbackScope: 'installer-files-only',
  launch: 'desktop',
  webview: 'webview2-required',
}

export function uninstallPlan(recipe = windowsConsumerRecipe) {
  return {
    stop: ['rume.exe', 'stop'],
    delete: recipe.uninstallDeletes,
    retain: [recipe.userData],
  }
}

export function rollbackPlan(previousFiles, failedFiles) {
  return {
    restore: previousFiles,
    discard: failedFiles,
    retainUserData: true,
  }
}
