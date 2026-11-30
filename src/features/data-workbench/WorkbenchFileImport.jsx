import React, { useEffect, useEffectEvent, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useCloudSync, useDataExportImport, useToast } from '../../hooks';
import DataImportWizardModal from '../../components/modals/DataImportWizardModal.jsx';
import GachaModals from '../../components/modals/GachaModals.jsx';
import { Toast } from '../../components/ui';

// Reuse the existing parser, account confirmation and persistence flow on both platforms.
export default function WorkbenchFileImport({ initialFile = null, onClose }) {
  const { toasts, showToast, removeToast } = useToast();
  const cloudSync = useCloudSync({ showToast });
  const { pendingImport, setPendingImport, handleImportFile, confirmImport, akegfPreview, akegfVerification, exportAkegfPreview, downloadSignedAkegf, saveSignedAkegf } = useDataExportImport({
    showToast,
    cloudSync,
  });
  const openInitialFile = useEffectEvent(file => handleImportFile({ target: { files: [file], value: '' } }));
  const hadPreview = useRef(false);
  useEffect(() => {
    if (!initialFile) return undefined;
    let active = true;
    // Let StrictMode finish replaying the mount before starting a cancellable import.
    queueMicrotask(() => { if (active) openInitialFile(initialFile); });
    return () => { active = false; };
  }, [initialFile]);
  useEffect(() => {
    if (pendingImport) hadPreview.current = true;
    else if (hadPreview.current) onClose();
  }, [onClose, pendingImport]);
  return (
    <>
      <DataImportWizardModal isOpen={Boolean(akegfPreview) || !pendingImport} onClose={onClose} onImportFile={handleImportFile}
        akegfPreview={akegfPreview} akegfVerification={akegfVerification} onExportAkegfPreview={exportAkegfPreview}
        onDownloadSignedAkegf={downloadSignedAkegf} onSaveSignedAkegf={saveSignedAkegf} />
      {pendingImport && !akegfPreview && createPortal(
        <GachaModals
          pendingImport={pendingImport}
          setPendingImport={setPendingImport}
          confirmImport={confirmImport}
          knownDrawers={[]}
          toasts={[]}
          confirmState={{ isOpen: false }}
          canEdit={false}
        />, document.body
      )}
      <Toast toasts={toasts} onRemove={removeToast} />
    </>
  );
}
