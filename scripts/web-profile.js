import { createHash } from 'node:crypto';

// These are complete, ordered upstream rows, including two conditional
// telemetry settings. Preserve tags, indentation and all unrelated rows.
const profiles = [
  ['dsh-base/cordis.patch.yml','ed6e2df2ffe66a7befa0acaa053a8075334585a33088f8008da0f4d6823292a0',
    ['session-telemetry-otel','command-feedback']],
  ['dsh-web-app/cordis.patch.yml','419e447aaa4751458e6f69de2e78c6279e402f5fb765fb7775e6201d0c68f6a7',
    ['office-kit','skill-office','deepseek-chat-import','action-cards','client-ui-action-cards',
      'creation-recommendations','client-ui-creation-recommendations','plugin-recommendations',
      'client-ui-plugin-recommendations','desktop-product-telemetry','product-analytics',
      'message-feedback','ui-message-feedback']],
  ['dsh-web-app/presets/standard.patch.yml','9319099c4137596bee93ce923f8b87ccb5144d99ebdd8c72748cd8b70c834358',
    ['tool-document']],
  ['dsh-web-app/presets/ptc.patch.yml','ad708c3b4e9734f90539e2b789838a3d2f049b3e079f89fab0341becde2f945a',
    ['tool-document']],
];

export function codingProfiles(read) {
  return profiles.map(([file,pin,ids])=>{
    const source=read(file);
    if (createHash('sha256').update(source).digest('hex')!==pin)
      throw Error('Unrecognized upstream profile '+file+'. Review the profile before rebuilding.');
    const lines=source.split('\n');
    for (const id of ids) {
      const indexes=lines.flatMap((line,i)=>line.trim()==='- id: '+id?[i]:[]);
      const [i]=indexes;
      if (indexes.length!==1 || !lines[i+1]?.trim().startsWith('name: '))
        throw Error('Unexpected plugin declaration '+id+' in '+file);
      const indent=' '.repeat(lines[i].indexOf('-')+2);
      const hasFlag=lines[i+2]?.startsWith(indent+'disabled:');
      lines.splice(i+2,Number(hasFlag),indent+'disabled: true');
    }
    if (file==='dsh-base/cordis.patch.yml')
      lines.push('- insert:', '    - id: qomposerchat','      name: ./pro.js','');
    return [file,lines.join('\n')];
  });
}
