export type PlistValue =
  | string
  | boolean
  | number
  | PlistDict
  | readonly PlistValue[];

export interface PlistDict {
  readonly [key: string]: PlistValue;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function renderValue(value: PlistValue, indent: string): string {
  if (typeof value === 'string') {
    return `${indent}<string>${escapeXml(value)}</string>\n`;
  }
  if (typeof value === 'boolean') {
    return `${indent}<${value ? 'true' : 'false'}/>\n`;
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return `${indent}<integer>${value}</integer>\n`;
    }
    return `${indent}<real>${value}</real>\n`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return `${indent}<array/>\n`;
    }
    let out = `${indent}<array>\n`;
    for (const item of value) {
      out += renderValue(item, `${indent}\t`);
    }
    out += `${indent}</array>\n`;
    return out;
  }
  const dict = value as PlistDict;
  const keys = Object.keys(dict).sort();
  if (keys.length === 0) {
    return `${indent}<dict/>\n`;
  }
  let out = `${indent}<dict>\n`;
  for (const key of keys) {
    out += `${indent}\t<key>${escapeXml(key)}</key>\n`;
    out += renderValue(dict[key], `${indent}\t`);
  }
  out += `${indent}</dict>\n`;
  return out;
}

export function serializePlist(root: PlistDict): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    renderValue(root, '') +
    '</plist>\n'
  );
}
