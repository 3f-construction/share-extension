import { BUTTON_ATTR } from './selectors';

const TOOLTIP_TEXT = 'Attach large encrypted file via 3F Secure Share (up to 1 GB)';
const CIRCUMFERENCE = 2 * Math.PI * 11; // r=11 inside 28x28

export interface OrangePaperclipController {
  element: HTMLElement;
  setUploading: (active: boolean, percent?: number) => void;
  setActive: (open: boolean) => void;
  destroy: () => void;
}

/**
 * Creates the 3F-branded Orange Paperclip toolbar button (#E6511A) matching Gmail's
 * 28x28 icon hit target, circular #FFF3EE hover background, and upload progress ring.
 */
export function createOrangePaperclipButton(
  onActivate: (anchorEl: HTMLElement) => void,
): OrangePaperclipController {
  const wrapper = document.createElement('div');
  wrapper.setAttribute(BUTTON_ATTR, 'true');
  wrapper.setAttribute('role', 'button');
  wrapper.setAttribute('tabindex', '0');
  wrapper.setAttribute('aria-label', TOOLTIP_TEXT);
  wrapper.setAttribute('data-tooltip', TOOLTIP_TEXT);
  wrapper.setAttribute('title', TOOLTIP_TEXT);

  Object.assign(wrapper.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    width: '28px',
    height: '28px',
    borderRadius: '50%',
    cursor: 'pointer',
    marginLeft: '2px',
    marginRight: '2px',
    verticalAlign: 'middle',
    transition: 'background-color 120ms ease, transform 120ms ease',
    userSelect: 'none',
    outline: 'none',
  });

  // Progress ring SVG (hidden when idle)
  const ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ringSvg.setAttribute('width', '28');
  ringSvg.setAttribute('height', '28');
  ringSvg.setAttribute('viewBox', '0 0 28 28');
  Object.assign(ringSvg.style, {
    position: 'absolute',
    inset: '0',
    pointerEvents: 'none',
    opacity: '0',
    transform: 'rotate(-90deg)',
    transition: 'opacity 150ms ease',
  });

  const trackCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  trackCircle.setAttribute('cx', '14');
  trackCircle.setAttribute('cy', '14');
  trackCircle.setAttribute('r', '11');
  trackCircle.setAttribute('fill', 'none');
  trackCircle.setAttribute('stroke', '#FFD8C8');
  trackCircle.setAttribute('stroke-width', '2');

  const progressCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  progressCircle.setAttribute('cx', '14');
  progressCircle.setAttribute('cy', '14');
  progressCircle.setAttribute('r', '11');
  progressCircle.setAttribute('fill', 'none');
  progressCircle.setAttribute('stroke', '#E6511A');
  progressCircle.setAttribute('stroke-width', '2.2');
  progressCircle.setAttribute('stroke-linecap', 'round');
  progressCircle.setAttribute('stroke-dasharray', String(CIRCUMFERENCE));
  progressCircle.setAttribute('stroke-dashoffset', String(CIRCUMFERENCE));

  ringSvg.appendChild(trackCircle);
  ringSvg.appendChild(progressCircle);

  // Crisp 20x20 SVG paperclip in 3F Construction Orange (#E6511A)
  const clipSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  clipSvg.setAttribute('width', '20');
  clipSvg.setAttribute('height', '20');
  clipSvg.setAttribute('viewBox', '0 0 24 24');
  clipSvg.setAttribute('fill', 'none');
  clipSvg.setAttribute('stroke', '#E6511A');
  clipSvg.setAttribute('stroke-width', '2.1');
  clipSvg.setAttribute('stroke-linecap', 'round');
  clipSvg.setAttribute('stroke-linejoin', 'round');
  clipSvg.style.transition = 'stroke 120ms ease';

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute(
    'd',
    'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  );
  clipSvg.appendChild(path);

  wrapper.appendChild(ringSvg);
  wrapper.appendChild(clipSvg);

  let isOpen = false;
  let isUploading = false;

  const updateVisual = (hovered: boolean) => {
    if (isOpen || isUploading || hovered) {
      wrapper.style.backgroundColor = '#FFF3EE';
      clipSvg.setAttribute('stroke', '#C84312');
    } else {
      wrapper.style.backgroundColor = 'transparent';
      clipSvg.setAttribute('stroke', '#E6511A');
    }
  };

  const onMouseEnter = () => updateVisual(true);
  const onMouseLeave = () => updateVisual(false);
  const onFocus = () => {
    wrapper.style.boxShadow = '0 0 0 2px rgba(230, 81, 26, 0.35)';
    updateVisual(true);
  };
  const onBlur = () => {
    wrapper.style.boxShadow = 'none';
    updateVisual(false);
  };
  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onActivate(wrapper);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onActivate(wrapper);
    }
  };

  wrapper.addEventListener('mouseenter', onMouseEnter);
  wrapper.addEventListener('mouseleave', onMouseLeave);
  wrapper.addEventListener('focus', onFocus);
  wrapper.addEventListener('blur', onBlur);
  wrapper.addEventListener('click', onClick);
  wrapper.addEventListener('keydown', onKeyDown);

  return {
    element: wrapper,
    setUploading(active: boolean, percent = 0) {
      isUploading = active;
      ringSvg.style.opacity = active ? '1' : '0';
      const clamped = Math.max(0, Math.min(100, percent));
      const offset = CIRCUMFERENCE * (1 - clamped / 100);
      progressCircle.setAttribute('stroke-dashoffset', String(offset));
      updateVisual(false);
    },
    setActive(open: boolean) {
      isOpen = open;
      wrapper.setAttribute('aria-expanded', open ? 'true' : 'false');
      updateVisual(false);
    },
    destroy() {
      wrapper.removeEventListener('mouseenter', onMouseEnter);
      wrapper.removeEventListener('mouseleave', onMouseLeave);
      wrapper.removeEventListener('focus', onFocus);
      wrapper.removeEventListener('blur', onBlur);
      wrapper.removeEventListener('click', onClick);
      wrapper.removeEventListener('keydown', onKeyDown);
      wrapper.remove();
    },
  };
}
