import React from 'react';
import ReactDOM from 'react-dom/client';
import { LARGE_FILE_NUDGE_THRESHOLD_BYTES } from '../../lib/config';
import { insertCardIntoComposeBody } from './card-template';
import { ComposePopover, LargeFileNudgeBanner } from './ComposePopover';
import {
  createOrangePaperclipButton,
  type OrangePaperclipController,
} from './OrangePaperclip';
import {
  MOUNTED_ATTR,
  extractComposeRecipients,
  extractComposeSubject,
  findComposeBody,
  findComposeRegions,
  hasGmailLargeFileWarning,
  resolveAttachMountAnchor,
} from './selectors';
import './style.css';

interface MountedComposeInstance {
  container: HTMLElement;
  paperclip: OrangePaperclipController;
  savedRange: Range | null;
  cleanupListeners: () => void;
}

export default defineContentScript({
  matches: ['https://mail.google.com/*'],
  runAt: 'document_idle',
  cssInjectionMode: 'ui',

  async main(ctx) {
    const mounted = new Map<HTMLElement, MountedComposeInstance>();
    let activePopover: {
      container: HTMLElement;
      ui: Awaited<ReturnType<typeof createShadowRootUi>>;
      root: ReactDOM.Root;
      uploading: boolean;
      cleanupOutsideClick: () => void;
    } | null = null;

    let activeNudge: {
      ui: Awaited<ReturnType<typeof createShadowRootUi>>;
      root: ReactDOM.Root;
    } | null = null;
    let nudgeDismissed = false;

    const closeNudge = () => {
      if (!activeNudge) return;
      activeNudge.root.unmount();
      activeNudge.ui.remove();
      activeNudge = null;
    };

    const closePopover = () => {
      if (!activePopover) return;
      activePopover.cleanupOutsideClick();
      const inst = mounted.get(activePopover.container);
      inst?.paperclip.setActive(false);
      activePopover.root.unmount();
      activePopover.ui.remove();
      activePopover = null;
    };

    const openPopoverFor = async (container: HTMLElement, prefillFiles?: File[]) => {
      closeNudge();
      if (activePopover?.container === container && !prefillFiles?.length) {
        if (!activePopover.uploading) {
          closePopover();
        }
        return;
      }
      if (activePopover?.uploading) return;
      closePopover();

      const inst = mounted.get(container);
      if (!inst) return;

      const anchorRect = inst.paperclip.element.getBoundingClientRect();
      const readRecipients = () => extractComposeRecipients(container);
      const initialSubject = extractComposeSubject(container);
      inst.paperclip.setActive(true);

      let reactRoot: ReactDOM.Root | null = null;
      const ui = await createShadowRootUi(ctx, {
        name: 'threef-secure-share-popover',
        position: 'inline',
        anchor: 'body',
        onMount(uiContainer) {
          const root = ReactDOM.createRoot(uiContainer);
          reactRoot = root;
          root.render(
            <ComposePopover
              anchorRect={anchorRect}
              composeContainer={container}
              readRecipients={readRecipients}
              initialSubject={initialSubject}
              initialFiles={prefillFiles}
              onInsertHtml={(html) => {
                const bodyEl = findComposeBody(container);
                if (bodyEl) {
                  insertCardIntoComposeBody(bodyEl, html, inst.savedRange);
                }
              }}
              onUploadStateChange={(uploading, percent) => {
                if (activePopover?.container === container) {
                  activePopover.uploading = uploading;
                }
                inst.paperclip.setUploading(uploading, percent);
              }}
              onClose={() => closePopover()}
            />,
          );
          return root;
        },
        onRemove(root) {
          root?.unmount();
        },
      });

      ui.mount();
      if (reactRoot) {
        const onPointerDown = (e: PointerEvent) => {
          if (!activePopover || activePopover.uploading) return;
          const path = e.composedPath();
          if (path.includes(ui.shadowHost) || path.includes(inst.paperclip.element)) {
            return;
          }
          closePopover();
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        activePopover = {
          container,
          ui,
          root: reactRoot,
          uploading: false,
          cleanupOutsideClick: () => document.removeEventListener('pointerdown', onPointerDown, true),
        };
      }
    };

    const showLargeFileNudge = async (container: HTMLElement, largeFiles?: File[]) => {
      if (nudgeDismissed || activeNudge || activePopover) return;
      let reactRoot: ReactDOM.Root | null = null;
      const ui = await createShadowRootUi(ctx, {
        name: 'threef-secure-share-nudge',
        position: 'inline',
        anchor: 'body',
        onMount(uiContainer) {
          const root = ReactDOM.createRoot(uiContainer);
          reactRoot = root;
          root.render(
            <LargeFileNudgeBanner
              onUseThreeF={() => {
                closeNudge();
                void openPopoverFor(container, largeFiles);
              }}
              onDismiss={() => {
                nudgeDismissed = true;
                closeNudge();
              }}
            />,
          );
          return root;
        },
        onRemove(root) {
          root?.unmount();
        },
      });
      ui.mount();
      if (reactRoot) {
        activeNudge = { ui, root: reactRoot };
      }
    };

    const mountComposeRegion = (
      container: HTMLElement,
      body: HTMLElement,
      nativeAttachButton: HTMLElement,
    ) => {
      if (mounted.has(container)) return;
      const anchor = resolveAttachMountAnchor(nativeAttachButton);
      if (anchor.getAttribute(MOUNTED_ATTR) === 'true') return;
      anchor.setAttribute(MOUNTED_ATTR, 'true');

      const paperclip = createOrangePaperclipButton(() => {
        void openPopoverFor(container);
      });
      anchor.insertAdjacentElement('afterend', paperclip.element);

      const instance: MountedComposeInstance = {
        container,
        paperclip,
        savedRange: null,
        cleanupListeners: () => {},
      };

      const saveCaret = () => {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          if (body.contains(range.commonAncestorContainer)) {
            instance.savedRange = range.cloneRange();
          }
        }
      };

      // Phase 3: Detect > 20 MB file drag/drop onto Gmail compose to offer 3F Secure Share
      const onDrop = (e: DragEvent) => {
        const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        const hasLarge = dropped.some((f) => f.size > LARGE_FILE_NUDGE_THRESHOLD_BYTES);
        if (hasLarge) {
          nudgeDismissed = false;
          void showLargeFileNudge(container, dropped);
        }
      };

      body.addEventListener('keyup', saveCaret);
      body.addEventListener('mouseup', saveCaret);
      body.addEventListener('focusout', saveCaret);
      container.addEventListener('drop', onDrop, true);

      instance.cleanupListeners = () => {
        body.removeEventListener('keyup', saveCaret);
        body.removeEventListener('mouseup', saveCaret);
        body.removeEventListener('focusout', saveCaret);
        container.removeEventListener('drop', onDrop, true);
      };

      mounted.set(container, instance);
    };

    const scanAndReconcile = () => {
      // Clean up compose dialogs removed from DOM
      for (const [container, inst] of mounted.entries()) {
        if (!document.contains(container) || !document.contains(inst.paperclip.element)) {
          if (activePopover?.container === container) {
            closePopover();
          }
          inst.cleanupListeners();
          inst.paperclip.destroy();
          mounted.delete(container);
        }
      }

      // Detect newly opened compose windows / inline replies
      const regions = findComposeRegions(document);
      for (const region of regions) {
        mountComposeRegion(region.container, region.body, region.nativeAttachButton);
      }

      // Show nudge if Gmail displays its "Large files must be shared with Google Drive" alert
      if (!nudgeDismissed && !activeNudge && regions.length > 0 && hasGmailLargeFileWarning(document)) {
        const firstCompose = regions[regions.length - 1]!.container;
        void showLargeFileNudge(firstCompose);
      }
    };

    // Debounced MutationObserver to handle Gmail SPA navigation & dynamic compose rendering
    let scanTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleScan = () => {
      if (scanTimer !== null) return;
      scanTimer = setTimeout(() => {
        scanTimer = null;
        scanAndReconcile();
      }, 180);
    };

    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, { childList: true, subtree: true });

    // Initial scan
    scanAndReconcile();

    ctx.onInvalidated(() => {
      observer.disconnect();
      if (scanTimer !== null) clearTimeout(scanTimer);
      closePopover();
      closeNudge();
      for (const inst of mounted.values()) {
        inst.cleanupListeners();
        inst.paperclip.destroy();
      }
      mounted.clear();
    });
  },
});
