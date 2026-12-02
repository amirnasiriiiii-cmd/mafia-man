


/* MAFIA MAN — SPEAKING & OPTIONAL CHALLENGE */
(function () {
  const oldRefreshPlayers = window.refreshPlayers;
  const oldRenderActions = window.renderActions;

  let challengePanelOpen = false;

  function decorateSpeaker() {
    document.querySelectorAll(
      '#players .royal-player-card'
    ).forEach(card => {
      const player = roomPlayers.find(
        p => p.UserId === card.dataset.userId
      );
      if (!player) return;

      card.querySelectorAll('.mafia-turn-badge')
        .forEach(el => el.remove());

      card.classList.toggle(
        'is-speaker',
        player.UserId === currentSpeakerId
      );

      if (player.UserId === currentSpeakerId) {
        const badge = document.createElement('small');
        badge.className = 'mafia-turn-badge';
        badge.textContent = '🎙 نوبت صحبت';
        card.appendChild(badge);
      }
    });
  }

  function makeButton(text, className, callback) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    if (className) button.className = className;
    button.addEventListener('click', callback);
    return button;
  }

  async function loadChallenges(container) {
    if (!container || currentPhase !== 'discussion') return;

    try {
      const result = await callSocial('listChallenges');
      const challenges = result.challenges || [];

      container.innerHTML = '';

      if (!challenges.length) {
        container.textContent = 'هنوز چالشی ثبت نشده است.';
        return;
      }

      challenges.forEach(challenge => {
        const row = document.createElement('div');
        row.className = 'mafia-challenge-row';

        const title = document.createElement('strong');
        title.textContent =
          challenge.senderName + ' ← ' + challenge.targetName;

        const description = document.createElement('div');
        description.textContent = challenge.description || '';

        const status = document.createElement('small');
        status.textContent =
          challenge.status === 'pending' ? 'در انتظار پاسخ' :
          challenge.status === 'accepted' ? 'پذیرفته شد' :
          challenge.status === 'rejected' ? 'رد شد' :
          challenge.status;

        row.append(title, description, status);

        if (
          challenge.targetId === userId &&
          challenge.status === 'pending'
        ) {
          const actions = document.createElement('div');
          actions.className = 'mafia-challenge-actions';

          const accept = makeButton('پذیرفتن', 'primary', async () => {
            await answerChallenge(challenge.id, 'accepted');
          });

          const reject = makeButton('رد کردن', 'secondary', async () => {
            await answerChallenge(challenge.id, 'rejected');
          });

          actions.append(accept, reject);
          row.appendChild(actions);
        }

        container.appendChild(row);
      });

    } catch (error) {
      console.warn('Challenge list:', error);
      container.textContent = 'دریافت چالش‌ها ناموفق بود.';
    }
  }

  async function answerChallenge(challengeId, decision) {
    try {
      const result = await callSocial('respondChallenge', {
        challengeId,
        decision
      });

      say(result.message || 'پاسخ چالش ثبت شد.');

      const list = document.getElementById('mafiaChallengeList');
      await loadChallenges(list);

    } catch (error) {
      say(error.message || 'ثبت پاسخ ناموفق بود.');
    }
  }

  function buildChallengeDock() {
    const game = document.getElementById('game');
    if (!game) return;

    let dock = document.getElementById('mafiaChallengeDock');

    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'mafiaChallengeDock';
      dock.className = 'mafia-challenge-dock';
      game.appendChild(dock);
    }

    dock.innerHTML = '';

    // فقط گوینده فعلی که گرداننده نیست، دکمه چالش دارد.
    if (
      currentPhase !== 'discussion' ||
      currentSpeakerId !== userId ||
      isModerator ||
      isPaused
    ) {
      dock.hidden = true;
      challengePanelOpen = false;
      return;
    }

    dock.hidden = false;

    const toggle = makeButton(
      '⚑',
      'mafia-challenge-icon',
      () => {
        challengePanelOpen = !challengePanelOpen;
        buildChallengeDock();
      }
    );

    toggle.title = 'ارسال چالش اختیاری';
    toggle.setAttribute('aria-label', 'ارسال چالش');

    dock.appendChild(toggle);

    if (!challengePanelOpen) return;

    const panel = document.createElement('section');
    panel.className = 'mafia-challenge-panel';

    const heading = document.createElement('strong');
    heading.textContent = 'ارسال چالش';

    const help = document.createElement('p');
    help.textContent = 'بازیکن موردنظرت را انتخاب کن و متن چالش را بنویس.';

    const select = document.createElement('select');
    select.id = 'mafiaChallengeTarget';

    const first = document.createElement('option');
    first.value = '';
    first.textContent = 'انتخاب بازیکن';
    select.appendChild(first);

    roomPlayers
      .filter(p =>
        p.UserId !== userId &&
        p.isAlive !== false
      )
      .forEach(player => {
        const option = document.createElement('option');
        option.value = player.UserId;
        option.textContent = player.PlayerName || 'بازیکن';
        select.appendChild(option);
      });

    const description = document.createElement('textarea');
    description.id = 'mafiaChallengeDescription';
    description.maxLength = 500;
    description.placeholder = 'متن یا موضوع چالش را بنویس...';

    const send = makeButton(
      'ارسال چالش',
      'primary',
      async () => {
        const targetId = select.value;
        const text = description.value.trim();

        if (!targetId) {
          say('ابتدا بازیکن هدف را انتخاب کن.');
          return;
        }

        if (!text) {
          say('متن چالش را وارد کن.');
          return;
        }

        send.disabled = true;

        try {
          const result = await callSocial('createChallenge', {
            targetId,
            title: 'چالش صحبت',
            description: text
          });

          say(result.message || 'چالش ارسال شد.');

          challengePanelOpen = false;
          buildChallengeDock();

          const list = document.getElementById('mafiaChallengeList');
          await loadChallenges(list);

        } catch (error) {
          say(error.message || 'ارسال چالش ناموفق بود.');
          send.disabled = false;
        }
      }
    );

    const close = makeButton(
      'بستن',
      'secondary',
      () => {
        challengePanelOpen = false;
        buildChallengeDock();
      }
    );

    panel.append(
      heading,
      help,
      select,
      description,
      send,
      close
    );

    dock.appendChild(panel);
  }

  async function refreshDiscussionPanel() {
    if (currentPhase !== 'discussion') return;

    try {
      const result = await callSocial('listSpeechReactions');

      const counts = document.getElementById('mafiaReactionCounts');

      if (counts) {
        counts.textContent =
          '👍 ' + (result.likes || 0) +
          '     👎 ' + (result.dislikes || 0);
      }

      document.querySelectorAll('[data-mafia-reaction]')
        .forEach(button => {
          button.classList.toggle(
            'selected',
            result.myReaction === button.dataset.mafiaReaction
          );
        });

    } catch (error) {
      console.warn('Speech reactions:', error);
    }

    await loadChallenges(
      document.getElementById('mafiaChallengeList')
    );

    buildChallengeDock();
  }

  window.refreshSpeakPanel = refreshDiscussionPanel;

  window.refreshPlayers = async function () {
    if (oldRefreshPlayers) {
      await oldRefreshPlayers.apply(this, arguments);
    }
    decorateSpeaker();
  };

  window.renderActions = function () {
    if (currentPhase !== 'discussion') {
      if (oldRenderActions) {
        oldRenderActions.apply(this, arguments);
      }

      const dock = document.getElementById('mafiaChallengeDock');
      if (dock) dock.hidden = true;

      return;
    }

    const area = document.getElementById('actionArea');
    if (!area) return;

    area.innerHTML = '';

    const speaker = roomPlayers.find(
      p => p.UserId === currentSpeakerId
    );

    const panel = document.createElement('section');
    panel.className = 'mafia-discussion-tools';

    const heading = document.createElement('div');
    heading.className = 'speech-tools-title';
    heading.textContent = 'نوبت صحبت';

    const current = document.createElement('div');
    current.className = 'mafia-current-speaker';
    current.textContent =
      'گوینده فعلی: ' + (speaker?.PlayerName || 'تعیین نشده');

    const reactionTitle = document.createElement('div');
    reactionTitle.className = 'mafia-subheading';
    reactionTitle.textContent = 'امتیاز صحبت';

    const counts = document.createElement('div');
    counts.id = 'mafiaReactionCounts';
    counts.className = 'mafia-reaction-counts';
    counts.textContent = 'در حال دریافت امتیازها...';

    const reactions = document.createElement('div');
    reactions.className = 'mafia-reaction-buttons';

    ['like', 'dislike'].forEach(type => {
      const button = makeButton(
        type === 'like' ? '👍 لایک' : '👎 دیس‌لایک',
        '',
        async () => {
          try {
            const result = await callSocial('reactToSpeech', {
              reaction: type
            });

            say(result.message || 'واکنش ثبت شد.');
            await refreshDiscussionPanel();

          } catch (error) {
            say(error.message || 'ثبت واکنش ناموفق بود.');
          }
        }
      );

      button.dataset.mafiaReaction = type;
      button.disabled =
        !currentSpeakerId ||
        currentSpeakerId === userId ||
        isPaused;

      reactions.appendChild(button);
    });

    const challengeTitle = document.createElement('div');
    challengeTitle.className = 'mafia-subheading';
    challengeTitle.textContent = 'چالش‌های اتاق';

    const challengeList = document.createElement('div');
    challengeList.id = 'mafiaChallengeList';
    challengeList.className = 'mafia-challenge-list';
    challengeList.textContent = 'در حال دریافت چالش‌ها...';

    panel.append(
      heading,
      current,
      reactionTitle,
      counts,
      reactions,
      challengeTitle,
      challengeList
    );

    area.appendChild(panel);

    decorateSpeaker();
    buildChallengeDock();
    refreshDiscussionPanel();
  };
})();

