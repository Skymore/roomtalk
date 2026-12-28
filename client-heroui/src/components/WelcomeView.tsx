import React from 'react';
import { Button } from '@heroui/react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';

interface WelcomeViewProps {
  onEnterRooms: () => void;
}

export const WelcomeView: React.FC<WelcomeViewProps> = ({ onEnterRooms }) => {
  const { t } = useTranslation();

  return (
    <div className="flex h-full w-full overflow-y-auto p-5 sm:p-8">
      <div className="m-auto flex min-w-0 flex-col items-center text-center">
        <img src="/roomtalk-logo.svg" alt="" className="mb-4 h-12 w-12" />
        <h2 className="mb-6 font-serif text-2xl font-medium leading-tight text-[#141413] dark:text-[#faf9f5] sm:text-3xl">{t('welcomeMessage')}</h2>
        <Button
          color="secondary"
          onPress={onEnterRooms}
          endContent={<Icon icon="lucide:arrow-right" className="h-4 w-4" aria-hidden="true" />}
          className="min-h-11 rounded-lg bg-secondary px-5 font-medium text-secondary-foreground"
        >
          {t('browseRooms')}
        </Button>
      </div>
    </div>
  );
};
