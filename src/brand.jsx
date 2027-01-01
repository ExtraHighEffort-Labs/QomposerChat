// Preserve the names consumed by the upstream slot API.
const FISH_LOGO_VIEWBOX = { width:30, height:30 };
// Filled outlines of the arc, speech bubble and dot for monochrome slots.
// Preserve the gap around the dot even without a background color.
const FISH_LOGO_PATH =
  'M17.288 4.466A10.8 10.8 0 0 1 23.615 11.502a.9 .9 0 0 1 -1.73 .496A9 9 0 0 0 16.612 6.134a.9 .9 0 0 1 .676 -1.668Z' +
  'M20.925 14.5A7.675 7.675 0 1 0 13.25 22.175H16.586A3.675 3.675 0 0 1 16.734 19.625H13.25' +
  'A5.125 5.125 0 1 1 18.375 14.5V17.855A3.675 3.675 0 0 1 20.925 17.519Z' +
  'M22.325 21.1a2.225 2.225 0 1 1 -4.45 0 2.225 2.225 0 1 1 4.45 0Z';
function FishLogo({size=24,className}) {
  return <svg width={size} height={size} className={className} viewBox="0 0 30 30"
    aria-hidden="true" focusable="false">{/* Q_MARK */}</svg>;
}
function BrandWordmark({size=24,className,includeMark=true}) {
  return <span className={className} role="img" aria-label="QomposerChat" style={{display:'inline-flex',alignItems:'center',gap:7,
    whiteSpace:'nowrap',fontWeight:620,fontSize:size*0.72,letterSpacing:'-0.045em',lineHeight:1.15}}>
    {includeMark && <FishLogo size={size}/>}<span>Qomposer<span style={{fontWeight:400}}>Chat</span></span>
  </span>;
}
