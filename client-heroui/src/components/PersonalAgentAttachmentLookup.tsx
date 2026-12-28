import React from 'react';
import {Button, Spinner} from '@heroui/react';
import {useTranslation} from 'react-i18next';
import {readPersonalAgentFiles, type PersonalAgentFile} from '../utils/personalAgent';

// Drafts and reviews can reference a file outside the library's first page.
export function PersonalAgentAttachmentLookup({clientId, id, onFound}: {
  clientId: string; id: string; onFound: (file: PersonalAgentFile) => void;
}) {
  const {t} = useTranslation();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!id || failed) return;
    let current = true;
    void readPersonalAgentFiles(clientId, 0, id).then(({files}) => {
      if (!current) return;
      const file = files.find(item => item.id === id && item.name.trim());
      if (file) onFound(file);
      else setFailed(true);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [clientId, id, failed, onFound]);

  if (!failed && id) return <Spinner size="sm" label={t('loading')}/>;
  return <span className="inline-flex flex-wrap items-center gap-2 text-sm">
    <span role="alert">{t('personalPendingUnavailable')}</span>
    {id && <Button size="sm" variant="light" onPress={() => setFailed(false)}>{t('retry')}</Button>}
  </span>;
}
