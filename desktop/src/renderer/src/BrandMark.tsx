import logo from './assets/logo.png';

/** Decorative: the name "HyperDrive" is always next to it. */
export function BrandMark() {
  return <img className="brand-mark" src={logo} width={28} height={28} alt="" draggable={false} />;
}
