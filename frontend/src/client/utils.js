import copy from 'copy-to-clipboard';

export const copyText = async(text, callback) => {
  await copy(text, {
    onCopy: () => {
      typeof callback === 'function' && callback();
    },
  });
};
