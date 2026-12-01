import { useCallback, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

export function useImportMethodSelection({ onOpenFileImport } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [selectedMethod, setSelectedMethod] = useState('');
  const requestedMethod = new URLSearchParams(location.search).get('import');
  // Preserve existing links that open the import picker.
  const requested = requestedMethod === 'choose' || requestedMethod === 'open';
  const method = selectedMethod || (requested ? 'choose' : '');
  const clearRequest = useCallback(() => {
    if (!requested) return;
    const params = new URLSearchParams(location.search);
    params.delete('import');
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
  }, [location.hash, location.pathname, location.search, navigate, requested]);
  const close = useCallback(() => {
    setSelectedMethod('');
    clearRequest();
  }, [clearRequest]);
  const openChooser = useCallback(() => setSelectedMethod('choose'), []);
  const chooseOfficial = useCallback(() => {
    clearRequest();
    setSelectedMethod('official');
  }, [clearRequest]);
  const chooseFile = useCallback(() => {
    clearRequest();
    if (typeof onOpenFileImport === 'function') {
      setSelectedMethod('');
      onOpenFileImport();
    } else {
      setSelectedMethod('file');
    }
  }, [clearRequest, onOpenFileImport]);
  const openWorkbench = useCallback((entry) => {
    setSelectedMethod('');
    const pathname = location.pathname.startsWith('/m/') ? '/m/data-workbench' : '/data-workbench';
    navigate({ pathname, search: `?import=${entry}` });
  }, [location.pathname, navigate]);
  const chooseManual = useCallback(() => openWorkbench('manual'), [openWorkbench]);
  const chooseScreenshot = useCallback(() => openWorkbench('screenshot'), [openWorkbench]);
  return { method, openChooser, close, chooseOfficial, chooseFile, chooseManual, chooseScreenshot };
}
