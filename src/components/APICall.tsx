import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Feature, GeoJsonProperties, Geometry } from 'geojson';
import {
  INTERFACES,
  INTERFACE_PARAMETER_MAPPING,
  DEFAULT_INTERFACE,
  DEFAULT_API_URL,
  type InterfaceName,
  type RequestParameters,
} from '../config/config';
import {
  Topic,
  TopicDefinitionOutside,
  toTopic,
  topicTooltip,
} from '../utils/topics';
import { normalizeApiUrl, resolveApiUrl } from '../utils/apiUrl';
import { buildRequest, validateGeometries } from '../utils/request';
import {
  selectInterface,
  topicsForInterface,
} from '../utils/interfaceSelection';
import ResponseActions from './ResponseActions';

const formatJsonPreserveNumbers = (json: string): string => {
  const tokens = json.match(
    /"(?:\\.|[^"\\])*"|[{}[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|\s+/g,
  );

  if (!tokens) return json;

  let result = '';
  let indent = 0;
  let afterComma = false;

  const newline = () => {
    result = result.trimEnd() + '\n' + '    '.repeat(indent);
  };

  for (const token of tokens) {
    if (/^\s+$/.test(token)) continue;

    if (token.startsWith('"')) {
      if (afterComma) newline();
      result += token;
      afterComma = false;
      continue;
    }

    switch (token) {
      case '{':
      case '[':
        result += token;
        indent++;
        newline();
        break;

      case '}':
      case ']':
        indent--;
        newline();
        result += token;
        break;

      case ',':
        result += ',';
        afterComma = true;
        break;

      case ':':
        result += ': ';
        break;

      default:
        if (afterComma) newline();
        result += token;
        afterComma = false;
    }
  }

  return result;
};

interface APICallProps {
  userGeometries: Feature<Geometry>[];
  addApiGeometries: (
    geometries: Feature<Geometry, GeoJsonProperties>[],
  ) => void;
}

// Parameter state on application start, derived like any interface switch.
const INITIAL_SELECTION = selectInterface(DEFAULT_INTERFACE, [], []);

const APICall: React.FC<APICallProps> = ({
  userGeometries,
  addApiGeometries,
}) => {
  const [result, setResult] = useState('');
  // Bumped on every new result, so even an identical response scrolls into view
  const [resultVersion, setResultVersion] = useState(0);
  const responseRef = useRef<HTMLDivElement>(null);
  // Full view of the response (fills the whole sidebar)
  const [responseExpanded, setResponseExpanded] = useState(false);
  const [apiUrl, setApiUrl] = useState<string>(resolveApiUrl(DEFAULT_API_URL));
  const [apiUrlDraft, setApiUrlDraft] = useState<string>(
    resolveApiUrl(DEFAULT_API_URL),
  );
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [topicsStatus, setTopicsStatus] = useState<
    'idle' | 'success' | 'error'
  >('idle');
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [selectedInterface, setSelectedInterface] =
    useState<InterfaceName>(DEFAULT_INTERFACE);
  const [returnGeometryChecked, setReturnGeometryChecked] = useState(
    INITIAL_SELECTION.returnGeometry,
  );
  const [parameterValues, setParameterValues] = useState<RequestParameters>(
    INITIAL_SELECTION.parameterValues,
  );

  const [requestHasShadow, setRequestHasShadow] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const requestAreaRef = useRef<HTMLDivElement>(null);

  const [showApiUrl, setShowApiUrl] = useState(false);
  const apiConnectionRef = useRef<HTMLDivElement>(null);

  // Parameters the user can edit for the selected interface
  const activeParameters = INTERFACE_PARAMETER_MAPPING[selectedInterface];

  // Load the available topics whenever the applied API URL changes. An
  // AbortController makes sure a slower in-flight request can't overwrite the
  // result of a newer one (last requested wins, not last resolved).
  useEffect(() => {
    const controller = new AbortController();

    // apiUrl is only ever a fetch() target (never script/innerHTML), so a
    // non-http scheme can't execute and no scheme check is needed.
    fetch(`${apiUrl}/topics`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }
        return response.json();
      })
      .then((data: TopicDefinitionOutside[]) => {
        setTopics(data.map(toTopic));
        setTopicsError(null);
        setTopicsStatus('success');
      })
      .catch((error) => {
        if (error.name === 'AbortError') return; // superseded by a newer request
        console.error('Failed to load topics', error);
        setTopics([]);
        setTopicsError(
          `Failed to load topics: ${error instanceof Error ? error.message : String(error)}`,
        );
        setTopicsStatus('error');
      });

    return () => controller.abort();
  }, [apiUrl]);

  // Close the API URL window on a click anywhere outside of it (or Escape).
  // The connection button belongs to the container, so it can still toggle.
  useEffect(() => {
    if (!showApiUrl) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!apiConnectionRef.current?.contains(event.target as Node)) {
        setShowApiUrl(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowApiUrl(false);
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showApiUrl]);

  useEffect(() => {
    const sidebar = sidebarRef.current;
    const actionArea = requestAreaRef.current;

    if (!sidebar || !actionArea) return;

    // Queried per update so conditionally rendered sections are included.
    const getContentElements = () =>
      Array.from(sidebar.querySelectorAll<HTMLElement>('.sidebar-content'));

    const updateShadow = () => {
      const actionRect = actionArea.getBoundingClientRect();

      const overlaps = getContentElements().some((element) => {
        const rect = element.getBoundingClientRect();

        return rect.bottom > actionRect.top && rect.top < actionRect.bottom;
      });

      setRequestHasShadow(overlaps);
    };

    updateShadow();

    sidebar.addEventListener('scroll', updateShadow, { passive: true });
    window.addEventListener('resize', updateShadow);

    const resizeObserver = new ResizeObserver(updateShadow);

    // The request area's size can change, e.g. when the preview
    // is opened/closed.
    resizeObserver.observe(actionArea);

    // Content areas can also change their size when the selected
    // interface changes and parameters appear/disappear.
    getContentElements().forEach((element) => {
      resizeObserver.observe(element);
    });

    return () => {
      sidebar.removeEventListener('scroll', updateShadow);
      window.removeEventListener('resize', updateShadow);
      resizeObserver.disconnect();
    };
  }, []);

  // Scroll to the response once it has rendered. scrollIntoView picks the
  // scrolling ancestor: the sidebar on desktop, the page on mobile.
  useEffect(() => {
    if (resultVersion === 0) return;

    const reduceMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    responseRef.current?.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  }, [resultVersion]);

  // Restore the scroll position after leaving the full view.
  useLayoutEffect(() => {
    if (responseExpanded || resultVersion === 0) return;

    responseRef.current?.scrollIntoView({
      behavior: 'instant',
      block: 'end',
    });
  }, [responseExpanded]);

  const showResult = (text: string) => {
    setResult(text);
    setResultVersion((prev) => prev + 1);
  };

  // Apply the edited API URL: reset the topic selection and let the effect
  // above reload the available topics from the new URL.
  const applyApiUrl = () => {
    setSelectedTopics([]);
    setApiUrl(normalizeApiUrl(apiUrlDraft));
  };

  type NumericParameterKey = Exclude<
    keyof RequestParameters,
    | 'returnBufferGeometry'
    | 'polygonExcludesInnerFeatures'
    | 'polygonExcludesEntirelyInnerFeatures'
  >;

  const handleParameterChange = (key: NumericParameterKey, value: string) => {
    setParameterValues((prev) => {
      const next = { ...prev };
      if (value === '') {
        delete next[key];
      } else {
        next[key] = Number(value);
      }

      // Min. Distance > 0 disables both polygon exclusion options.
      if (key === 'minDistanceToNeighbour' && Number(value) > 0) {
        next.polygonExcludesInnerFeatures = false;
        next.polygonExcludesEntirelyInnerFeatures = false;
      }

      return next;
    });
  };

  const handleBufferGeometryChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    setParameterValues((prev) => ({
      ...prev,
      returnBufferGeometry: event.target.checked,
    }));
  };

  const supportsBuffer = (interfaceName: InterfaceName) => {
    const parameters = INTERFACE_PARAMETER_MAPPING[interfaceName];

    return (
      parameters.includes('buffer') &&
      parameters.includes('returnBufferGeometry')
    );
  };

  const handlePolygonExclusionChange = (
    key:
      'polygonExcludesInnerFeatures' | 'polygonExcludesEntirelyInnerFeatures',
    checked: boolean,
  ) => {
    setParameterValues((prev) => ({
      ...prev,
      [key]: checked,

      // The two polygon exclusion options are mutually exclusive.
      ...(checked
        ? {
            [key === 'polygonExcludesInnerFeatures'
              ? 'polygonExcludesEntirelyInnerFeatures'
              : 'polygonExcludesInnerFeatures']: false,

            // Activating a polygon exclusion resets Min. Distance to 0.
            minDistanceToNeighbour: 0,
          }
        : {}),
    }));
  };

  const handleInterfaceChange = (
    event: React.ChangeEvent<HTMLSelectElement>,
  ) => {
    // The select only allows valid InterfaceName values.
    const nextInterface = event.target.value as InterfaceName;

    const selection = selectInterface(nextInterface, topics, selectedTopics, {
      interfaceName: selectedInterface,
      parameterValues,
      returnGeometry: returnGeometryChecked,
    });

    setSelectedInterface(nextInterface);
    setParameterValues(selection.parameterValues);
    setReturnGeometryChecked(selection.returnGeometry);
    setSelectedTopics(selection.selectedTopics);
  };

  const handleTopicChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { value, checked } = event.target;
    setSelectedTopics((prev) =>
      checked ? [...prev, value] : prev.filter((topic) => topic !== value),
    );
  };

  const toggleGeometryCheckbox = () => {
    setReturnGeometryChecked((prev) => !prev);
  };

  // Shared by the request preview and the actual send so both always match.
  const currentRequest = () =>
    buildRequest({
      apiUrl,
      interfaceName: selectedInterface,
      topics: selectedTopics,
      geometries: userGeometries,
      returnGeometry: returnGeometryChecked,
      parameters: parameterValues,
    });

  const sendGeometryToAPI = () => {
    const problem = validateGeometries(
      selectedInterface,
      userGeometries,
      parameterValues,
    );
    if (problem) {
      console.error(problem);
      showResult(problem);
      return;
    }

    const { url, body } = currentRequest();

    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
      .then(async (response) => {
        const responseText = await response.text();

        if (!response.ok) {
          let details = responseText;

          try {
            details = JSON.stringify(JSON.parse(responseText), undefined, 4);
          } catch {
            // Keep the original text
          }

          const status =
            `HTTP ${response.status} ${response.statusText}`.trimEnd();

          throw new Error(details ? `${status}\n\n${details}` : status);
        }

        showResult(formatJsonPreserveNumbers(responseText));

        // Additionally parse the JSON for geometry processing:
        return JSON.parse(responseText) as Feature<
          Geometry,
          GeoJsonProperties
        >[];
      })
      .then((data) => {
        if (
          returnGeometryChecked ||
          parameterValues.returnBufferGeometry === true
        ) {
          addApiGeometries(data);
        }
      })
      .catch((error) => {
        console.error('Request failed', error);
        showResult(
          `Request failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  };

  const availableTopics = topicsForInterface(selectedInterface, topics);

  // While the typed URL differs from the applied one, show a "pending" state
  const apiUrlStatus =
    normalizeApiUrl(apiUrlDraft) !== apiUrl ? 'pending' : topicsStatus;
  const apiUrlPending = apiUrlStatus === 'pending';

  const applyButtonLabel = apiUrlPending
    ? 'Apply URL and load topics'
    : 'Reload topics';

  // Live preview of what Send would post, rebuilt from current selections.
  const { url: previewUrl, body: previewBody } = currentRequest();
  const requestPreview = `POST ${previewUrl}\n\n${JSON.stringify(previewBody, undefined, 2)}`;

  const polygonExclusionActive =
    parameterValues.polygonExcludesInnerFeatures === true;

  const entirePolygonExclusionActive =
    parameterValues.polygonExcludesEntirelyInnerFeatures === true;

  const minDistanceActive = (parameterValues.minDistanceToNeighbour ?? 0) > 0;

  const hasExclusiveParameter =
    polygonExclusionActive || entirePolygonExclusionActive || minDistanceActive;

  return (
    <div
      className={`sidebar${responseExpanded ? ' sidebar--response-expanded' : ''}`}
      ref={sidebarRef}
    >
      <header className="sidebar-header">
        <div className="sidebar-header-main">
          <div className="sidebar-header-title">
            <h1>GeospatialAnalyzer Playground</h1>
            <p>Demo Client for the API.</p>
          </div>

          <div className="api-connection" ref={apiConnectionRef}>
            <button
              type="button"
              className={`api-connection-button${showApiUrl ? ' is-open' : ''}`}
              onClick={() => setShowApiUrl((prev) => !prev)}
              aria-label="API connection settings"
              aria-expanded={showApiUrl}
              title="API connection settings"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
            </button>

            {showApiUrl && (
              <div className="api-connection-panel">
                <button
                  type="button"
                  className="api-connection-close"
                  onClick={() => setShowApiUrl(false)}
                  aria-label="Close API connection settings"
                  title="Close"
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
                <fieldset>
                  <legend>API URL</legend>

                  <div className="api-url-row">
                    <div
                      className={`api-url-input-wrapper api-url-input-wrapper--${apiUrlStatus}`}
                    >
                      <input
                        type="text"
                        name="apiUrl"
                        className="api-url-input"
                        value={apiUrlDraft}
                        onChange={(e) => setApiUrlDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') applyApiUrl();
                        }}
                      />
                      <span className="api-url-status" />
                    </div>

                    <button
                      type="button"
                      className="btn--apply-api-url"
                      onClick={applyApiUrl}
                      title={applyButtonLabel}
                      aria-label={applyButtonLabel}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        {apiUrlPending ? (
                          <polyline points="20 6 9 17 4 12" />
                        ) : (
                          <>
                            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                            <polyline points="21 3 21 8 16 8" />
                          </>
                        )}
                      </svg>
                    </button>
                  </div>

                  {topicsError && (
                    <p className="api-url-error">{topicsError}</p>
                  )}
                </fieldset>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="sidebar-content">
        <h3>Analysis</h3>
        <p>Configure your spatial query.</p>

        <fieldset>
          <legend>Choose Tool</legend>
          <select
            name="selectedInterface"
            value={selectedInterface}
            onChange={handleInterfaceChange}
          >
            {INTERFACES.map((iface) => (
              <option key={iface} value={iface}>
                {iface}
              </option>
            ))}
          </select>
        </fieldset>

        <fieldset>
          <legend>Set Parameters</legend>
          {activeParameters.length > 0 ? (
            <>
              {activeParameters.includes('count') && (
                <div className="parameter-row">
                  <input
                    id="count"
                    type="number"
                    value={parameterValues.count ?? ''}
                    onChange={(e) =>
                      handleParameterChange('count', e.target.value)
                    }
                  />
                  <label htmlFor="count">Count</label>
                </div>
              )}

              {activeParameters.includes('minDistanceToNeighbour') && (
                <div
                  className={`parameter-row ${hasExclusiveParameter && !minDistanceActive ? 'parameter-row--dimmed' : ''}`}
                >
                  <input
                    id="minDistanceToNeighbour"
                    type="number"
                    min="0"
                    value={parameterValues.minDistanceToNeighbour ?? ''}
                    onChange={(e) =>
                      handleParameterChange(
                        'minDistanceToNeighbour',
                        e.target.value,
                      )
                    }
                  />
                  <label htmlFor="minDistanceToNeighbour">
                    Min. Distance to Neighbour [m]
                  </label>
                </div>
              )}

              {activeParameters.includes('maxDistanceToNeighbour') && (
                <div className="parameter-row">
                  <input
                    id="maxDistanceToNeighbour"
                    type="number"
                    value={parameterValues.maxDistanceToNeighbour ?? ''}
                    onChange={(e) =>
                      handleParameterChange(
                        'maxDistanceToNeighbour',
                        e.target.value,
                      )
                    }
                  />
                  <label htmlFor="maxDistanceToNeighbour">
                    Max. Distance to Neighbour [m]
                  </label>
                </div>
              )}

              {activeParameters.includes('polygonExcludesInnerFeatures') && (
                <div
                  className={`parameter-row ${hasExclusiveParameter && !polygonExclusionActive ? 'parameter-row--dimmed' : ''}`}
                >
                  <input
                    id="polygonExcludesInnerFeatures"
                    type="checkbox"
                    checked={
                      parameterValues.polygonExcludesInnerFeatures ?? false
                    }
                    onChange={(e) =>
                      handlePolygonExclusionChange(
                        'polygonExcludesInnerFeatures',
                        e.target.checked,
                      )
                    }
                  />
                  <label htmlFor="polygonExcludesInnerFeatures">
                    Exclude features partly or entirely inside polygon
                  </label>
                </div>
              )}

              {activeParameters.includes(
                'polygonExcludesEntirelyInnerFeatures',
              ) && (
                <div
                  className={`parameter-row ${hasExclusiveParameter && !entirePolygonExclusionActive ? 'parameter-row--dimmed' : ''}`}
                >
                  <input
                    id="polygonExcludesEntirelyInnerFeatures"
                    type="checkbox"
                    checked={
                      parameterValues.polygonExcludesEntirelyInnerFeatures ??
                      false
                    }
                    onChange={(e) =>
                      handlePolygonExclusionChange(
                        'polygonExcludesEntirelyInnerFeatures',
                        e.target.checked,
                      )
                    }
                  />
                  <label htmlFor="polygonExcludesEntirelyInnerFeatures">
                    Exclude features entirely inside polygon
                  </label>
                </div>
              )}

              {activeParameters.includes('returnGeometry') && (
                <div className="parameter-row">
                  <input
                    id="returnGeometry"
                    type="checkbox"
                    checked={returnGeometryChecked}
                    onChange={toggleGeometryCheckbox}
                  />
                  <label htmlFor="returnGeometry">Return Result Geometry</label>
                </div>
              )}
            </>
          ) : (
            <p className="empty">Not supported by the selected tool.</p>
          )}
        </fieldset>
      </div>

      <div className="sidebar-content">
        <h3>Input</h3>
        <p>Draw a geometry on the map.</p>

        <fieldset>
          <legend>Buffer</legend>

          {supportsBuffer(selectedInterface) ? (
            <>
              <div className="parameter-row">
                <input
                  id="buffer"
                  type="number"
                  min="0"
                  value={parameterValues.buffer ?? ''}
                  onChange={(e) =>
                    handleParameterChange('buffer', e.target.value)
                  }
                />
                <label htmlFor="buffer">Buffer Distance [m]</label>
              </div>

              <div className="parameter-row">
                <input
                  id="returnBufferGeometry"
                  type="checkbox"
                  checked={parameterValues.returnBufferGeometry ?? false}
                  onChange={handleBufferGeometryChange}
                />
                <label htmlFor="returnBufferGeometry">
                  Return Buffer Geometry
                </label>
              </div>
            </>
          ) : (
            <p className="empty">Not supported by the selected tool.</p>
          )}
        </fieldset>
      </div>

      <div className="sidebar-content sidebar-content--topics">
        <h3>Topics</h3>
        <p>Select the available datasets to query.</p>
        <fieldset>
          {availableTopics.length === 0 ? (
            <p className="empty">No topics available.</p>
          ) : (
            <div className="topic-checkbox-list">
              {availableTopics.map((topic) => (
                <label
                  key={topic.identifier}
                  className="topic-checkbox"
                  title={topicTooltip(topic)}
                >
                  <input
                    type="checkbox"
                    name="selectedTopics"
                    value={topic.identifier}
                    checked={selectedTopics.includes(topic.identifier)}
                    onChange={handleTopicChange}
                  />
                  <span>{topic.identifier}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
      </div>

      <div
        ref={requestAreaRef}
        className={`sidebar-request${requestHasShadow ? ' sidebar-request--shadow' : ''}`}
      >
        <details className="query-preview">
          <summary>Request preview</summary>
          <pre className="query-preview__body">{requestPreview}</pre>
        </details>

        <button className="btn--send-geometry" onClick={sendGeometryToAPI}>
          Send Request to API
        </button>
      </div>

      <div
        className="sidebar-content sidebar-content--response"
        ref={responseRef}
      >
        <div className="response-header">
          <div className="response-header__text">
            <h3>Response</h3>
            <p>Click on mapped features to view their properties.</p>
          </div>

          <ResponseActions
            text={result}
            expanded={responseExpanded}
            onToggleExpanded={() => setResponseExpanded((prev) => !prev)}
            showCopy={false}
            showExpand={true}
          />
        </div>

        <fieldset className="response-field">
          {/* Compact placeholder until a response arrives, so the sidebar
              doesn't reserve space for an empty field. */}
          {result ? (
            <>
              <textarea
                className="response-textarea"
                value={result}
                readOnly
                cols={50}
                rows={15}
              />

              {/* Hide the Copy-Button until a response is given. */}
              <ResponseActions
                text={result}
                expanded={responseExpanded}
                onToggleExpanded={() => setResponseExpanded((prev) => !prev)}
                showCopy={true}
                showExpand={false}
              />
            </>
          ) : (
            <p className="empty">No response yet.</p>
          )}
        </fieldset>
      </div>
    </div>
  );
};

export default APICall;
