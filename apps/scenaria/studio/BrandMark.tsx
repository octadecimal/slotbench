import { createContext, useContext } from 'react';

export function BrandMark() {
  return <img className="brand-mark" aria-hidden="true" alt="" src="/assets/scenaria-icon.svg" width={19} height={19} />;
}

/** A tour's sample has no way home. Following the link would unload the page that waits under the tour. */
export const HomeLink = createContext(true);

export function Brand() {
  const name = <><BrandMark /><span className="brand-name">Scenaria</span></>;
  return useContext(HomeLink) ? <a className="brand" href="/" aria-label="Scenaria Home">{name}</a> : <span className="brand">{name}</span>;
}
