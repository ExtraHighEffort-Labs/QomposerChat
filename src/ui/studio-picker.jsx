import { labLogo } from './lab-logos.js';
import { arrange, order, providerCount } from './studio-picker.js';

export { arrange, order };
export const searchLabel = 'Search models or providers';

const Line = ({ d, className }) => <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor"
  strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d}/></svg>;

export const SearchIcon = () => <Line className="qc-picker-find" d="M11 7A4 4 0 1 1 3 7a4 4 0 0 1 8 0Zm-1 3 3.5 3.5"/>;

export const Header = ({ groups }) => <div className="qc-picker-head">
  <span className="qc-picker-title">Choose model</span>
  {groups.length > 0 && <span className="qc-picker-count">{providerCount(groups)}</span>}
</div>;

function Logo({ model }) {
  const logo = labLogo(model.name) ?? labLogo(model.id);
  return <span className="qc-picker-logo" aria-hidden="true" style={logo ? { '--qc-lab': logo.color } : undefined}>
    {logo
      ? <svg viewBox={logo.viewBox} fill="currentColor"><path fillRule="evenodd" d={logo.path}/></svg>
      : <Line d="M8 2.5 13 5.25v5.5L8 13.5l-5-2.75v-5.5L8 2.5ZM3 5.25 8 8l5-2.75M8 8v5.5"/>}
  </span>;
}

// Plain functions keep the native refs, roving index and slot in one render.
export function rows({ families, id, state, busy, active, searching, setRef, highlight, choose, label, Dot }) {
  const option = (family, route, className, labelledby, children) => {
    const { group, model, index } = route;
    const selected = state.current?.provider === group.id && state.current.model === model.id;
    const pending = state.pending?.provider === group.id && state.pending.model === model.id;
    return <button key={group.id + '\n' + model.id} ref={node => setRef(index, node)} type="button" role="menuitemradio"
      aria-checked={selected} aria-labelledby={labelledby} id={id + '-model-' + index} tabIndex={searching ? -1 : 0}
      className={className} data-highlighted={index === active ? '' : undefined}
      data-provider-id={group.id} data-model-id={model.id} title={model.name + ' · ' + route.label} disabled={busy}
      onFocus={() => highlight(index, false)}
      onMouseMove={busy || index === active ? undefined : () => highlight(index, true)}
      onClick={() => choose({ provider: group.id, model: model.id })}>
      {children}
      {(pending || selected) && <span className="qc-picker-check">{pending ? <Dot state="ongoing"/> : <Line d="m3.5 8.5 3 3 6-7"/>}</span>}
    </button>;
  };
  const name = (family, route, selected) => label(route.group.provider, route.model, selected,
    <span className="qc-picker-name">{family.name}{family.tags.map(tag =>
      <React.Fragment key={tag}>{' '}<span className="qc-picker-tag">{tag}</span></React.Fragment>)}</span>);

  return families.map(family => {
    const first = family.routes[0];
    const current = family.routes.find(({ group, model }) =>
      state.current?.provider === group.id && state.current.model === model.id);
    if (family.routes.length === 1) return option(family, first, 'qc-picker-row', undefined, <>
      <Logo model={first.model}/>
      <span className="qc-picker-copy">{name(family, first, !!current)}{' '}
        <span className="qc-picker-provider">{first.label}</span></span>
    </>);
    const title = id + '-family-' + first.index;
    return <div key={first.group.id + '\n' + first.model.id + '\nfamily'} className="qc-picker-family" role="group"
      aria-labelledby={title} data-current={current ? '' : undefined}>
      <div className="qc-picker-family-head">
        <Logo model={first.model}/>
        <span className="qc-picker-copy"><span id={title}>{name(family, current ?? first, !!current)}</span>
          <span className="qc-picker-provider" aria-hidden="true">Choose provider</span></span>
      </div>
      <div className="qc-picker-routes" role="presentation">
        {family.routes.map(route => option(family, route, 'qc-picker-route', title + ' ' + title + '-' + route.index,
          <span id={title + '-' + route.index}>{route.label}</span>))}
      </div>
    </div>;
  });
}
