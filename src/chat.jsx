// Reuse the same pinned primitives as the sidebar in the conversation bundle.
const { FishLogo: ChatMark, BrandWordmark: ChatWordmark } = _deepseek_ai_dsh_client_ui_primitives_client;

function OrbitLeading({blank, children}) {
  return <orbitReact.Fragment>{children}{blank && <span className="orbit-name"><ChatWordmark includeMark={false}/></span>}</orbitReact.Fragment>;
}

// Keep the context meter outside the disclosure so capacity is always visible.
function OrbitUsage({children}) {
  return <details className="orbit-usage">
    <summary>Usage</summary>
    <div className="orbit-readings">{children}</div>
  </details>;
}

// The native workspace picker, agent preset and draft stay mounted outside
// this opening view. Other plugins can still supply a mark or wrap the title.
function HeroShell({ t, renderSlot, headline, standalone=false, children, studioSession, pickWorkspace }) {
  if (!standalone) return <div className="orbit-embedded-title">{headline ?? t('hero.headline')}{children}</div>;
  const title = <span>{t('hero.headline')}</span>;
  return <div className="orbit-welcome">
    {renderSlot('conversation.hero.brand.mark', {size:56,studioSession,pickWorkspace}, {fallback:<ChatMark className="qc-hero-mark" size={56}/>})}
    <h1>{headline ?? renderSlot('conversation.hero.headline', {}, {children:title})}</h1>
    {children}
  </div>;
}
