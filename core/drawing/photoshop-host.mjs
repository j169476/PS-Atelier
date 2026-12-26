// UXP reports product versions, not marketing years. Permit only calibrated builds.
export const photoshopVersions = Object.freeze(['25.9.0', '28.0.0'])
export const legacyVersion = photoshopVersions[0]

// UXP bundles and single-shot scripts run without Node's module loader.
export const hostSource = 'const photoshopVersions=Object.freeze(' + JSON.stringify(photoshopVersions) + ');'
