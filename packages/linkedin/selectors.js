/**
 * LinkedIn DOM selectors, in one place.
 *
 * LinkedIn reskins often and these WILL rot. Each entry is a list of
 * candidates tried in order, so a rename usually breaks one tool rather than
 * the server. When a tool reports "couldn't find X on the page", open the page
 * in `node login.js`'s window, inspect it, and add the new selector here.
 */
export const S = {
  conversationItem: ['li.msg-conversation-listitem', '.msg-conversations-container__convo-item'],
  conversationName: [
    '.msg-conversation-listitem__participant-names',
    '.msg-conversation-card__participant-names',
  ],
  conversationSnippet: ['.msg-conversation-card__message-snippet'],
  conversationTime: ['time', '.msg-conversation-listitem__time-stamp'],

  messageItem: ['.msg-s-event-listitem', '.msg-s-message-list__event'],
  messageSender: ['.msg-s-message-group__name'],
  messageBody: ['.msg-s-event-listitem__body'],
  messageTime: ['time', '.msg-s-message-group__timestamp'],

  composeBox: ['.msg-form__contenteditable', 'div[role="textbox"][contenteditable="true"]'],
  sendButton: ['.msg-form__send-button', 'button.msg-form__send-btn'],

  jobCard: ['.job-card-container', '.jobs-search-results__list-item'],
  jobCardTitle: ['.job-card-list__title', '.job-card-container__link'],
  jobCardCompany: ['.job-card-container__primary-description', '.artdeco-entity-lockup__subtitle'],
  jobCardLocation: ['.job-card-container__metadata-item', '.artdeco-entity-lockup__caption'],

  jobTitle: ['.job-details-jobs-unified-top-card__job-title', 'h1'],
  jobCompany: ['.job-details-jobs-unified-top-card__company-name'],
  jobDescription: ['.jobs-description__content', '#job-details'],

  profileName: ['h1'],
  profileHeadline: ['.text-body-medium.break-words', '.top-card-layout__headline'],
  profileLocation: ['.text-body-small.inline.t-black--light.break-words'],
  profileSection: ['section'],

  connectionCard: ['.mn-connection-card'],
  connectionName: ['.mn-connection-card__name'],
  connectionOccupation: ['.mn-connection-card__occupation'],

  invitationCard: ['.invitation-card', '.invitation-card__container'],
  invitationName: ['.invitation-card__title', '.invitation-card__tvm-title'],
  invitationSubtitle: ['.invitation-card__subtitle'],

  feedPost: ['.feed-shared-update-v2', 'div[data-urn*="activity"]'],
  feedAuthor: ['.update-components-actor__title'],
  feedText: ['.update-components-text', '.feed-shared-update-v2__description'],

  postTrigger: ['.share-box-feed-entry__trigger', 'button.share-box-feed-entry__trigger'],
  // LinkedIn moved the composer from Quill (.ql-editor) to TipTap/ProseMirror.
  postEditor: ['.ProseMirror[contenteditable="true"]', 'div[role="textbox"][contenteditable="true"]', '.ql-editor'],
  postSubmit: ['.share-actions__primary-action', 'button.share-actions__primary-action'],
};
